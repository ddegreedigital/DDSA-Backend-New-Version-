// Partners under a programme. A programme can hold MANY — FCMB is one sponsor
// bank under agric, not the programme itself.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate);

// GET /partners?programme=AGRIC-DEMO-001
router.get('/', asyncHandler(async (req, res) => {
  const { programme } = req.query;
  const { limit, offset } = parsePage(req.query);
  const where = programme ? 'WHERE programme_id=$1' : '';
  const params = programme ? [programme] : [];
  const total = Number((await query(`SELECT COUNT(*)::int n FROM partners ${where}`, params)).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  const order = programme ? 'name' : 'programme_id, name';
  const { rows } = await query(`SELECT * FROM partners ${where} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, params);
  res.json(rows);
}));

// POST /partners  (ops_admin)  { name, kind, programme_id, status }
router.post('/', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.programme_id) throw new ApiError(400, 'name and programme_id required');
  const { rows } = await query(
    `INSERT INTO partners (name, kind, programme_id, status)
     VALUES ($1,COALESCE($2,'sponsor_bank'),$3,COALESCE($4,'active')) RETURNING *`,
    [b.name, b.kind, b.programme_id, b.status]
  );
  await audit(req, 'partner.create', 'partner', rows[0].id);
  res.status(201).json(rows[0]);
}));

module.exports = router;
