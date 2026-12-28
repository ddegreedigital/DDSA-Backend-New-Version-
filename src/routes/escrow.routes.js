// Escrow + reconciliation (ops_admin). View balances and entries, reconcile a
// programme, and record a bank adjustment (which reconciliation surfaces).
const express = require('express');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const escrow = require('../services/escrow');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));

// GET /escrow  -> all programme escrow balances
router.get('/', asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM escrow_accounts ORDER BY programme_id`)).rows);
}));

// GET /escrow/:programme/entries
router.get('/:programme/entries', asyncHandler(async (req, res) => {
  res.json((await query(
    `SELECT direction, amount, note, journal_id, created_at FROM escrow_entries
     WHERE programme_id=$1 ORDER BY created_at`, [req.params.programme]
  )).rows);
}));

// GET /escrow/:programme/reconcile
router.get('/:programme/reconcile', asyncHandler(async (req, res) => {
  const report = await withTransaction((client) => escrow.reconcile(client, req.params.programme));
  res.json(report);
}));

// POST /escrow/:programme/adjust  { amount, note }  -> a bank line we must reconcile
router.post('/:programme/adjust', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (b.amount == null) throw new ApiError(400, 'amount required');
  await withTransaction((client) => escrow.bankAdjust(client, req.params.programme, b.amount, b.note));
  await audit(req, 'escrow.bank_adjust', 'programme', req.params.programme, { amount: b.amount });
  res.json(await withTransaction((client) => escrow.reconcile(client, req.params.programme)));
}));

module.exports = router;
