// Team Lead + Group Lead routes. Maker-checker with separation of duties.
// Territory-scoped: a reviewer sees only farmers whose agent is in their territory.
//   Team Lead  verifies (SUBMITTED -> VERIFIED)
//   Group Lead approves (VERIFIED  -> APPROVED), and cannot be the verifier.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const { FARMER } = require('../lib/status');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate, requireRole(roles.TEAM_LEAD, roles.GROUP_LEAD));

async function inTerritoryOr404(reviewer, farmerId) {
  const { rows } = await query(
    `SELECT f.* FROM farmers f JOIN users a ON a.id = f.agent_id
     WHERE f.id = $1 AND ($2::text IS NULL OR a.territory = $2)`,
    [farmerId, reviewer.territory]
  );
  if (!rows[0]) throw new ApiError(404, 'Farmer not found in your territory');
  return rows[0];
}

// GET /review/queue  -> team_lead: SUBMITTED; group_lead: VERIFIED
router.get('/queue', asyncHandler(async (req, res) => {
  const want = req.user.role === roles.TEAM_LEAD ? FARMER.SUBMITTED : FARMER.VERIFIED;
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(
    `SELECT COUNT(*)::int n FROM farmers f JOIN users a ON a.id = f.agent_id
     WHERE f.status = $1 AND ($2::text IS NULL OR a.territory = $2)`, [want, req.user.territory]
  )).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  const { rows } = await query(
    `SELECT f.id, f.full_name, f.programme_id, f.status, f.verified_by, f.created_at
     FROM farmers f JOIN users a ON a.id = f.agent_id
     WHERE f.status = $1 AND ($2::text IS NULL OR a.territory = $2)
     ORDER BY f.created_at ASC LIMIT ${limit} OFFSET ${offset}`,
    [want, req.user.territory]
  );
  res.json(rows);
}));

// POST /review/farmers/:id/verify  (team_lead)  SUBMITTED -> VERIFIED
router.post('/farmers/:id/verify', requireRole(roles.TEAM_LEAD), asyncHandler(async (req, res) => {
  const f = await inTerritoryOr404(req.user, req.params.id);
  if (f.status !== FARMER.SUBMITTED) throw new ApiError(409, 'Record is not SUBMITTED');
  const { rows } = await query(
    `UPDATE farmers SET status='VERIFIED', verified_by=$2, updated_at=now()
     WHERE id=$1 RETURNING id, status, verified_by`,
    [f.id, req.user.sub]
  );
  await audit(req, 'farmer.verify', 'farmer', f.id);
  res.json(rows[0]);
}));

// POST /review/farmers/:id/approve  (group_lead)  VERIFIED -> APPROVED
// Separation of duties: the approver cannot be the verifier.
router.post('/farmers/:id/approve', requireRole(roles.GROUP_LEAD), asyncHandler(async (req, res) => {
  const f = await inTerritoryOr404(req.user, req.params.id);
  if (f.status !== FARMER.VERIFIED) throw new ApiError(409, 'Record is not VERIFIED');
  if (f.verified_by && f.verified_by === req.user.sub) {
    throw new ApiError(409, 'Separation of duties: you verified this record', 'SOD');
  }
  const { rows } = await query(
    `UPDATE farmers SET status='APPROVED', approved_by=$2, updated_at=now()
     WHERE id=$1 RETURNING id, status, verified_by, approved_by`,
    [f.id, req.user.sub]
  );
  await audit(req, 'farmer.approve', 'farmer', f.id);
  res.json(rows[0]);
}));

// POST /review/farmers/:id/return  -> back to the agent as DRAFT
router.post('/farmers/:id/return', asyncHandler(async (req, res) => {
  const f = await inTerritoryOr404(req.user, req.params.id);
  if (![FARMER.SUBMITTED, FARMER.VERIFIED].includes(f.status)) {
    throw new ApiError(409, 'Only SUBMITTED or VERIFIED records can be returned');
  }
  const { rows } = await query(
    `UPDATE farmers SET status='DRAFT', verified_by=NULL, updated_at=now()
     WHERE id=$1 RETURNING id, status`,
    [f.id]
  );
  await audit(req, 'farmer.return', 'farmer', f.id, { reason: (req.body || {}).reason || null });
  res.json(rows[0]);
}));

module.exports = router;
