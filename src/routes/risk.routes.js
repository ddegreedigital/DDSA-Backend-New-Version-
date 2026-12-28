// Risk & compliance (ops_admin): fraud rules + flags, dispute log, geo-fences.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const risk = require('../services/risk');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));

// --- rules ---
router.get('/rules', asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM fraud_rules ORDER BY threshold`)).rows);
}));
router.post('/rules', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name || b.threshold == null) throw new ApiError(400, 'name and threshold required');
  const { rows } = await query(
    `INSERT INTO fraud_rules (name, kind, threshold, severity, active)
     VALUES ($1,COALESCE($2,'amount_over'),$3,COALESCE($4,'review'),COALESCE($5,true)) RETURNING *`,
    [b.name, b.kind, b.threshold, b.severity, b.active]
  );
  await audit(req, 'fraud_rule.create', 'fraud_rule', rows[0].id);
  res.status(201).json(rows[0]);
}));

// --- deactivate (or reactivate) a rule ---
router.post('/rules/:id/active', asyncHandler(async (req, res) => {
  const active = (req.body || {}).active !== false;
  const { rows, rowCount } = await query(
    `UPDATE fraud_rules SET active=$1 WHERE id=$2 RETURNING *`, [active, req.params.id]
  );
  if (!rowCount) throw new ApiError(404, 'rule not found');
  await audit(req, 'fraud_rule.active', 'fraud_rule', req.params.id, { active });
  res.json(rows[0]);
}));

// --- evaluate an amount against the active rules (records flags) ---
router.post('/evaluate', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (b.amount == null) throw new ApiError(400, 'amount required');
  const out = await withTransaction((client) =>
    risk.evaluate(client, { amount: b.amount, subjectType: b.subject_type || 'manual', subjectId: b.subject_id }));
  res.json(out);
}));

// --- flags ---
router.get('/flags', asyncHandler(async (req, res) => {
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(`SELECT COUNT(*)::int n FROM fraud_flags`)).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  res.json((await query(`SELECT * FROM fraud_flags ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`)).rows);
}));
router.post('/flags/:id/resolve', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `UPDATE fraud_flags SET status='resolved' WHERE id=$1 RETURNING id, status`, [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'flag not found');
  res.json(rows[0]);
}));

// --- disputes ---
router.get('/disputes', asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM disputes ORDER BY created_at DESC`)).rows);
}));
router.post('/disputes', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const { rows } = await query(
    `INSERT INTO disputes (subject_type, subject_id, reason, raised_by)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [b.subject_type, b.subject_id, b.reason, req.user.sub]
  );
  res.status(201).json(rows[0]);
}));

// --- geo-fences ---
router.get('/geofence', asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM geo_fences ORDER BY name`)).rows);
}));
router.post('/geofence', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name) throw new ApiError(400, 'name required');
  const { rows } = await query(
    `INSERT INTO geo_fences (name, latitude, longitude, radius_km)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [b.name, b.latitude, b.longitude, b.radius_km]
  );
  res.status(201).json(rows[0]);
}));

module.exports = router;
