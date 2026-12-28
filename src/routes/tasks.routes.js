// PRPM (Piece-Rate) routes. An agent claims a priced task, completes it and
// submits; a Team Lead verifies, which activates settlement through CSPE.
// This is the piece-rate counterpart to the EBPM farmer flow.
const express = require('express');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const cspe = require('../services/cspe');

const router = express.Router();
router.use(authenticate);

// GET /tasks  (agent) -> open tasks the agent can claim
router.get('/', requireRole(roles.AGENT), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT t.id, t.title, t.tier, t.status, t.programme_id, p.sector, p.unit_amount,
            p.field_schema
     FROM tasks t JOIN programmes p ON p.programme_id = t.programme_id
     WHERE t.status = 'OPEN' AND p.processing_model = 'PRPM'
     ORDER BY t.created_at ASC`
  );
  res.json(rows);
}));

// GET /tasks/mine  (agent)
router.get('/mine', requireRole(roles.AGENT), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT id, title, tier, status, programme_id FROM tasks
     WHERE agent_id = $1 ORDER BY updated_at DESC`,
    [req.user.sub]
  );
  res.json(rows);
}));

// POST /tasks/:id/claim  (agent)  OPEN -> CLAIMED
router.post('/:id/claim', requireRole(roles.AGENT), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `UPDATE tasks SET status='CLAIMED', agent_id=$2, updated_at=now()
     WHERE id=$1 AND status='OPEN' RETURNING id, status, agent_id`,
    [req.params.id, req.user.sub]
  );
  if (!rows[0]) throw new ApiError(409, 'Task is not open');
  await audit(req, 'task.claim', 'task', req.params.id);
  res.json(rows[0]);
}));

// POST /tasks/:id/submit  (agent)  CLAIMED -> SUBMITTED (own task only)
router.post('/:id/submit', requireRole(roles.AGENT), asyncHandler(async (req, res) => {
  const details = (req.body && req.body.details) ? JSON.stringify(req.body.details) : null;
  const { rows } = await query(
    `UPDATE tasks SET status='SUBMITTED', details=COALESCE($3, details), updated_at=now()
     WHERE id=$1 AND agent_id=$2 AND status='CLAIMED' RETURNING id, status`,
    [req.params.id, req.user.sub, details]
  );
  if (!rows[0]) throw new ApiError(409, 'Task is not yours or not CLAIMED');
  await audit(req, 'task.submit', 'task', req.params.id);
  res.json(rows[0]);
}));

// POST /tasks/:id/verify  (team_lead)  SUBMITTED -> VERIFIED, then activate settlement
router.post('/:id/verify', requireRole(roles.TEAM_LEAD), asyncHandler(async (req, res) => {
  const out = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM tasks WHERE id=$1 FOR UPDATE`, [req.params.id]
    );
    const task = rows[0];
    if (!task) throw new ApiError(404, 'Task not found');
    if (task.status !== 'SUBMITTED') throw new ApiError(409, 'Task is not SUBMITTED');

    await client.query(
      `UPDATE tasks SET status='VERIFIED', verified_by=$2, updated_at=now() WHERE id=$1`,
      [task.id, req.user.sub]
    );
    // PRPM activation: a verified task becomes a settleable unit via CSPE.
    const { ledger, journal } = await cspe.activate(client, {
      programmeId: task.programme_id, agentId: task.agent_id,
      sourceType: 'task', sourceId: task.id,
    });
    return { ledger, journal };
  });
  await audit(req, 'task.verify', 'task', req.params.id);
  res.json({ status: 'VERIFIED', ledger: out.ledger, journal: out.journal });
}));

module.exports = router;
