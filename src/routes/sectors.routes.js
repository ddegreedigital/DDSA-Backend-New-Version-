// Sector catalog. A sector is config, not code — the same engine serves every
// one. Admin can add a sector; anyone signed in can list them.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate);

// GET /sectors  -> the catalog, with how many programmes each has
router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT s.code, s.name, s.default_model,
            COUNT(p.programme_id)::int AS programmes
     FROM sectors s LEFT JOIN programmes p ON p.sector = s.code
     GROUP BY s.code, s.name, s.default_model
     ORDER BY s.name`
  );
  res.json(rows);
}));

// POST /sectors  (ops_admin)  -> add or update a sector
router.post('/', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.code || !b.name) throw new ApiError(400, 'code and name are required');
  const model = b.default_model || 'PRPM';
  if (!['PRPM', 'EBPM', 'CSPE'].includes(model)) {
    throw new ApiError(400, 'default_model must be PRPM, EBPM or CSPE');
  }
  const { rows } = await query(
    `INSERT INTO sectors (code, name, default_model) VALUES ($1,$2,$3)
     ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, default_model=EXCLUDED.default_model
     RETURNING *`,
    [b.code, b.name, model]
  );
  await audit(req, 'sector.upsert', 'sector', b.code);
  res.status(201).json(rows[0]);
}));

module.exports = router;
