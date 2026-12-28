// Tax: WHT profiles + withholding records. Ops manage profiles and view the
// remittance ledger; any earner can see their own profile and total withheld.
const express = require('express');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const tax = require('../services/tax');

const router = express.Router();
router.use(authenticate);

// --- self: my tax position -------------------------------------------------
router.get('/me', asyncHandler(async (req, res) => {
  const profile = await withTransaction((c) => tax.getProfile(c, req.user.sub));
  const totals = await withTransaction((c) => tax.withheldFor(c, req.user.sub));
  res.json({ profile, ...totals });
}));

// --- ops: manage profiles and remittance ledger ---------------------------
router.use(requireRole(roles.OPS_ADMIN));

router.get('/profiles', asyncHandler(async (req, res) => {
  res.json((await query(
    `SELECT tp.*, u.full_name AS name, u.role FROM tax_profiles tp JOIN users u ON u.id=tp.user_id ORDER BY u.full_name`
  )).rows);
}));

// Upsert a profile for an earner. { user_id, tin, kind, wht_rate, exempt }
router.post('/profiles', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.user_id) throw new ApiError(400, 'user_id required');
  const rate = b.wht_rate == null ? 0 : Number(b.wht_rate);
  if (rate < 0 || rate > 1) throw new ApiError(400, 'wht_rate must be a fraction 0..1');
  const row = (await query(
    `INSERT INTO tax_profiles (user_id, tin, kind, wht_rate, exempt)
     VALUES ($1,$2,COALESCE($3,'individual'),$4,COALESCE($5,false))
     ON CONFLICT (user_id) DO UPDATE SET tin=EXCLUDED.tin, kind=EXCLUDED.kind,
       wht_rate=EXCLUDED.wht_rate, exempt=EXCLUDED.exempt
     RETURNING *`,
    [b.user_id, b.tin || null, b.kind || null, rate, b.exempt]
  )).rows[0];
  await audit(req, 'tax.profile_set', 'user', b.user_id, { wht_rate: rate, exempt: !!b.exempt });
  res.status(201).json(row);
}));

// Withholding ledger (what we owe FIRS), optionally per user.
router.get('/withholdings', asyncHandler(async (req, res) => {
  const { user_id } = req.query;
  const rows = (await query(
    `SELECT tw.*, u.full_name AS name FROM tax_withholdings tw JOIN users u ON u.id=tw.user_id
     ${user_id ? 'WHERE tw.user_id=$1' : ''} ORDER BY tw.created_at`,
    user_id ? [user_id] : []
  )).rows;
  const total = rows.reduce((s, r) => s + Number(r.wht_amount), 0);
  res.json({ total_wht: Math.round(total * 100) / 100, entries: rows });
}));

module.exports = router;
