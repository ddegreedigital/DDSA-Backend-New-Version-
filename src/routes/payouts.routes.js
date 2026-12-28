// Payout & remittance batches. Segregation of duties:
//   ops_admin  -> draft, execute
//   group_lead -> approve, reject   (and never the creator)
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const payouts = require('../services/payouts');

const router = express.Router();
router.use(authenticate);
router.use(require('../middleware/idempotency').idempotency);

const KINDS = ['agent_payout', 'wht_remittance', 'gam_pool'];

// GET /payouts/batches  (ops + group lead can view)
router.get('/batches', requireRole(roles.OPS_ADMIN, roles.GROUP_LEAD), asyncHandler(async (req, res) => {
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(`SELECT COUNT(*)::int n FROM payout_batches`)).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  res.json((await query(`SELECT * FROM payout_batches ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`)).rows);
}));

router.get('/batches/:id', requireRole(roles.OPS_ADMIN, roles.GROUP_LEAD), asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => payouts.getBatch(c, req.params.id)));
}));

// POST /payouts/batches { kind }  (ops drafts by sweeping balances)
router.post('/batches', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const kind = (req.body || {}).kind;
  if (!KINDS.includes(kind)) throw new ApiError(400, `kind must be one of ${KINDS.join(', ')}`);
  const batch = await withTransaction((c) => payouts.createBatch(c, kind, req.user.sub, (req.body || {}).provider));
  await audit(req, 'payout.draft', 'batch', batch.id, { kind, provider: batch.provider, total: batch.total_amount });
  res.status(201).json(batch);
}));

// POST /payouts/batches/:id/approve  (group lead, not the creator)
router.post('/batches/:id/approve', requireRole(roles.GROUP_LEAD), asyncHandler(async (req, res) => {
  const batch = await withTransaction((c) => payouts.approve(c, req.params.id, req.user.sub));
  await audit(req, 'payout.approve', 'batch', batch.id, {});
  res.json(batch);
}));

// POST /payouts/batches/:id/reject  (group lead)
router.post('/batches/:id/reject', requireRole(roles.GROUP_LEAD), asyncHandler(async (req, res) => {
  const batch = await withTransaction((c) => payouts.reject(c, req.params.id));
  await audit(req, 'payout.reject', 'batch', batch.id, {});
  res.json(batch);
}));

// POST /payouts/batches/:id/execute  (ops, only once APPROVED)
router.post('/batches/:id/execute', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const batch = await withTransaction((c) => payouts.execute(c, req.params.id));
  await audit(req, 'payout.execute', 'batch', batch.id, { total: batch.total_amount });
  res.json(batch);
}));

// POST /payouts/payees/:userId/account  (ops) — set a payee's disbursement account
router.post('/payees/:userId/account', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.bank_code || !b.nuban) throw new ApiError(400, 'bank_code and nuban required');
  const u = await withTransaction((c) => payouts.setPayeeAccount(c, req.params.userId, b.bank_code, b.nuban));
  await audit(req, 'payout.set_account', 'user', req.params.userId, { bank_code: b.bank_code });
  res.json(u);
}));

module.exports = router;
