// Programme admin (ops_admin). Define programmes and their processing model,
// and create PRPM tasks. This is the control surface for CSPE: a programme's
// processing_model decides which engine its work runs through.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const cfg = require('../services/programmeConfig');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));

const DEFAULT_SPLIT = { split_agent: 0.5, split_ambassador: 0.15, split_super_agent: 0.10, split_ddsa: 0.15, split_gam_pool: 0.10 };

// GET /programmes  (?active=true to filter)
router.get('/', asyncHandler(async (req, res) => {
  const onlyActive = req.query.active === 'true';
  const { rows } = await query(
    `SELECT * FROM programmes ${onlyActive ? 'WHERE active=true' : ''} ORDER BY programme_id`
  );
  res.json(rows);
}));

// GET /programmes/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const p = (await query(`SELECT * FROM programmes WHERE programme_id=$1`, [req.params.id])).rows[0];
  if (!p) throw new ApiError(404, 'Programme not found');
  res.json(p);
}));

// POST /programmes  -> define a programme (split defaults to the standard 50/15/10/15/10 and is validated)
router.post('/', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.programme_id || !b.processing_model) {
    throw new ApiError(400, 'programme_id and processing_model are required');
  }
  if (!['PRPM', 'EBPM', 'CSPE'].includes(b.processing_model)) {
    throw new ApiError(400, 'processing_model must be PRPM, EBPM or CSPE');
  }
  const split = cfg.validateSplit(cfg.mergeSplit(DEFAULT_SPLIT, b));
  const fieldSchema = b.field_schema ? JSON.stringify(b.field_schema) : null;
  const { rows } = await query(
    `INSERT INTO programmes (programme_id, name, sector, processing_model, unit_amount,
        split_agent, split_ambassador, split_super_agent, split_ddsa, split_gam_pool, cashless, field_schema, active)
     VALUES ($1,$2,$3,$4,COALESCE($5,450),$6,$7,$8,$9,$10,COALESCE($11,true),$12,COALESCE($13,true))
     ON CONFLICT (programme_id) DO UPDATE SET
        name=EXCLUDED.name, sector=EXCLUDED.sector, processing_model=EXCLUDED.processing_model,
        unit_amount=EXCLUDED.unit_amount, split_agent=EXCLUDED.split_agent, split_ambassador=EXCLUDED.split_ambassador,
        split_super_agent=EXCLUDED.split_super_agent, split_ddsa=EXCLUDED.split_ddsa, split_gam_pool=EXCLUDED.split_gam_pool,
        cashless=EXCLUDED.cashless, field_schema=EXCLUDED.field_schema
     RETURNING *`,
    [b.programme_id, b.name, b.sector, b.processing_model, b.unit_amount,
     split.split_agent, split.split_ambassador, split.split_super_agent, split.split_ddsa, split.split_gam_pool,
     b.cashless, fieldSchema, b.active]
  );
  await audit(req, 'programme.upsert', 'programme', b.programme_id);
  res.status(201).json(rows[0]);
}));

// PATCH /programmes/:id  -> update economics; any split change is re-validated against the whole set
router.patch('/:id', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const p = (await query(`SELECT * FROM programmes WHERE programme_id=$1`, [req.params.id])).rows[0];
  if (!p) throw new ApiError(404, 'Programme not found');
  const touchesSplit = cfg.SPLIT_KEYS.some((k) => b[k] != null);
  const split = touchesSplit ? cfg.validateSplit(cfg.mergeSplit(p, b)) : null;
  const { rows } = await query(
    `UPDATE programmes SET
        name = COALESCE($2, name),
        unit_amount = COALESCE($3, unit_amount),
        cashless = COALESCE($4, cashless),
        split_agent = COALESCE($5, split_agent),
        split_ambassador = COALESCE($6, split_ambassador),
        split_super_agent = COALESCE($7, split_super_agent),
        split_ddsa = COALESCE($8, split_ddsa),
        split_gam_pool = COALESCE($9, split_gam_pool),
        field_schema = COALESCE($10, field_schema)
     WHERE programme_id=$1 RETURNING *`,
    [req.params.id, b.name, b.unit_amount, b.cashless,
     split && split.split_agent, split && split.split_ambassador, split && split.split_super_agent,
     split && split.split_ddsa, split && split.split_gam_pool,
     b.field_schema ? JSON.stringify(b.field_schema) : null]
  );
  await audit(req, 'programme.update', 'programme', req.params.id, { split: touchesSplit });
  res.json(rows[0]);
}));

// POST /programmes/:id/activate  |  /deactivate
async function setActive(req, res, active) {
  const { rows, rowCount } = await query(
    `UPDATE programmes SET active=$1 WHERE programme_id=$2 RETURNING *`, [active, req.params.id]
  );
  if (!rowCount) throw new ApiError(404, 'Programme not found');
  await audit(req, active ? 'programme.activate' : 'programme.deactivate', 'programme', req.params.id);
  res.json(rows[0]);
}
router.post('/:id/activate', asyncHandler((req, res) => setActive(req, res, true)));
router.post('/:id/deactivate', asyncHandler((req, res) => setActive(req, res, false)));

// GET /programmes/:id/preview-split?unit=NNN  -> naira breakdown (defaults to the stored unit_amount)
router.get('/:id/preview-split', asyncHandler(async (req, res) => {
  const p = (await query(`SELECT * FROM programmes WHERE programme_id=$1`, [req.params.id])).rows[0];
  if (!p) throw new ApiError(404, 'Programme not found');
  const unit = req.query.unit != null ? Number(req.query.unit) : Number(p.unit_amount);
  res.json(cfg.previewSplit(unit, p));
}));

// POST /programmes/:id/tasks  -> create a PRPM task to be claimed
router.post('/:id/tasks', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.title) throw new ApiError(400, 'title is required');
  const prog = (await query(`SELECT processing_model, active FROM programmes WHERE programme_id=$1`, [req.params.id])).rows[0];
  if (!prog) throw new ApiError(404, 'Programme not found');
  if (!prog.active) throw new ApiError(409, 'Programme is not active', 'PROGRAMME_INACTIVE');
  if (prog.processing_model !== 'PRPM') throw new ApiError(409, 'Tasks belong to PRPM programmes only');
  const { rows } = await query(
    `INSERT INTO tasks (programme_id, title, tier, customer_ref, details)
     VALUES ($1,$2,COALESCE($3,'Basic'),$4,$5) RETURNING *`,
    [req.params.id, b.title, b.tier, b.customer_ref, b.details ? JSON.stringify(b.details) : null]
  );
  await audit(req, 'task.create', 'task', rows[0].id);
  res.status(201).json(rows[0]);
}));

module.exports = router;
