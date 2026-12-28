// Operations / Admin routes (ops_admin). Settles any activation (farmer or
// task) through the shared pipeline, with the collection gate, plus the live
// dashboard. Work is keyed by journal id, so it is model-agnostic.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const settlement = require('../services/settlement');
const fcmb = require('../adapters/fcmb');
const payments = require('../adapters/payments');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));
router.use(require('../middleware/idempotency').idempotency);

async function journalOr404(client, journalId) {
  const j = await settlement.getJournalById(client, journalId);
  if (!j) throw new ApiError(404, 'Settlement journal not found');
  return j;
}

// GET /ops/work  -> every activation and its settlement stage, any model
router.get('/work', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT sj.id AS journal_id, sj.stage, sj.source_type, sj.programme_id,
            sj.settlement_ref, sj.collection_ref,
            COALESCE(f.full_name, t.title) AS label,
            p.processing_model,
            cl.gross_amount, cl.agent_share, cl.ambassador_share, cl.super_agent_share,
            cl.ddsa_share, cl.gam_pool_share
     FROM settlement_journal sj
     LEFT JOIN farmers f ON f.id = sj.source_id AND sj.source_type = 'farmer'
     LEFT JOIN tasks t   ON t.id = sj.source_id AND sj.source_type = 'task'
     LEFT JOIN programmes p ON p.programme_id = sj.programme_id
     LEFT JOIN commission_ledger cl ON cl.id = sj.ledger_id
     ORDER BY sj.created_at DESC LIMIT ${(req._pg = parsePage(req.query)).limit} OFFSET ${req._pg.offset}`
  );
  setPageHeaders(res, { total: Number((await query(`SELECT COUNT(*)::int n FROM settlement_journal`)).rows[0].n), limit: req._pg.limit, offset: req._pg.offset });
  res.json(rows);
}));

router.post('/work/:journalId/allocate', asyncHandler(async (req, res) => {
  const out = await withTransaction(async (client) => {
    const j = await journalOr404(client, req.params.journalId);
    const updated = await settlement.allocate(client, j);
    const { rows } = await client.query(`SELECT * FROM commission_ledger WHERE id=$1`, [j.ledger_id]);
    return { journal: updated, split: rows[0] };
  });
  await audit(req, 'settlement.allocate', 'journal', req.params.journalId);
  res.json(out);
}));

router.post('/work/:journalId/reserve', asyncHandler(async (req, res) => {
  const updated = await withTransaction(async (client) => {
    const j = await journalOr404(client, req.params.journalId);
    return settlement.reserve(client, j);
  });
  await audit(req, 'settlement.reserve', 'journal', req.params.journalId);
  res.json({ journal: updated, message: 'Reserved — awaits collection' });
}));

router.post('/work/:journalId/confirm-collection', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.reference) throw new ApiError(400, 'reference is required');
  await fcmb.confirmCollection({ reference: b.reference }); // simulated partner confirmation
  const updated = await withTransaction(async (client) => {
    const j = await journalOr404(client, req.params.journalId);
    return settlement.confirmCollection(client, j, {
      reference: b.reference,
      collectionAcct: b.collectionAcct || 'DEMO.AGRIC.BANK',
      clearingAcct: b.clearingAcct || 'DEMO.AGRIC.CLEAR',
    });
  });
  await audit(req, 'settlement.confirm_collection', 'journal', req.params.journalId, { reference: b.reference });
  res.json({ journal: updated, message: 'Finance journal recorded' });
}));

// The collection gate.
router.post('/work/:journalId/execute', asyncHandler(async (req, res) => {
  const out = await withTransaction(async (client) => {
    const j = await journalOr404(client, req.params.journalId);
    const ledger = (await client.query(`SELECT * FROM commission_ledger WHERE id=$1`, [j.ledger_id])).rows[0];
    const cfg = (await client.query(
      `SELECT cashless FROM programmes WHERE programme_id=$1`, [j.programme_id]
    )).rows[0];
    const cashless = cfg ? cfg.cashless : true;
    return settlement.execute(client, j, { cashless, ledger, payments });
  });
  await audit(req, 'settlement.execute', 'journal', req.params.journalId, { paidOut: out.paidOut });
  res.json({
    journal: out.journal,
    message: out.paidOut ? 'Wallet realized (paid)' : 'Wallet realized (accrued, cashless)',
  });
}));

// GET /ops/dashboard  -> live aggregates across models
router.get('/dashboard', asyncHandler(async (req, res) => {
  const [farmers, tasks, stages, wallets, upline, programmes] = await Promise.all([
    query(`SELECT status, COUNT(*)::int AS n FROM farmers GROUP BY status`),
    query(`SELECT status, COUNT(*)::int AS n FROM tasks GROUP BY status`),
    query(`SELECT stage, COUNT(*)::int AS n FROM settlement_journal GROUP BY stage`),
    query(`SELECT COALESCE(SUM(balance_accrued),0) AS total_accrued,
                   COALESCE(SUM(balance_available),0) AS total_available FROM wallets`),
    query(`SELECT role, COALESCE(SUM(balance),0) AS held FROM pending_upline_accounts GROUP BY role`),
    query(`SELECT processing_model, COUNT(*)::int AS n FROM programmes GROUP BY processing_model`),
  ]);
  res.json({
    farmers_by_status: farmers.rows,
    tasks_by_status: tasks.rows,
    settlement_by_stage: stages.rows,
    wallet_totals: wallets.rows[0],
    pending_upline: upline.rows,
    programmes_by_model: programmes.rows,
  });
}));

module.exports = router;
