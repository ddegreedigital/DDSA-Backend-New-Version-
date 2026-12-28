// Lending (DAFI / AgroPass). Agent applies for a farmer; ops approves ONLY on an
// APPROVED EOP (the underwriting gate); disburse creates the loan + repayment
// schedule. Cashless until the FCMB adapter is wired.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const { round2 } = require('../services/commission');
const events = require('../services/events');

const router = express.Router();
router.use(authenticate);
router.use(require('../middleware/idempotency').idempotency);

// GET /lending/products
router.get('/products', asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM loan_products ORDER BY name`)).rows);
}));

// POST /lending/products  (ops_admin)
router.post('/products', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name || b.principal_max == null) throw new ApiError(400, 'name and principal_max required');
  const { rows } = await query(
    `INSERT INTO loan_products (name, programme_id, principal_max, interest_rate, tenor_months, provider)
     VALUES ($1,$2,$3,COALESCE($4,0.10),COALESCE($5,6),$6) RETURNING *`,
    [b.name, b.programme_id, b.principal_max, b.interest_rate, b.tenor_months, b.provider]
  );
  res.status(201).json(rows[0]);
}));

// POST /lending/applications  (agent)  { farmer_id, product_id, amount }
router.post('/applications', requireRole(roles.AGENT), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.farmer_id || b.amount == null) throw new ApiError(400, 'farmer_id and amount required');
  const farmer = (await query(`SELECT * FROM farmers WHERE id=$1 AND agent_id=$2`, [b.farmer_id, req.user.sub])).rows[0];
  if (!farmer) throw new ApiError(404, 'farmer not found');
  const prod = b.product_id ? (await query(`SELECT * FROM loan_products WHERE id=$1`, [b.product_id])).rows[0] : null;
  if (prod && Number(b.amount) > Number(prod.principal_max)) {
    throw new ApiError(400, 'amount exceeds product principal_max');
  }
  const eop = (await query(`SELECT id FROM eop WHERE farmer_id=$1 ORDER BY version DESC LIMIT 1`, [b.farmer_id])).rows[0];
  const { rows } = await query(
    `INSERT INTO loan_applications (farmer_id, programme_id, product_id, amount, eop_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [b.farmer_id, farmer.programme_id, b.product_id || null, b.amount, eop ? eop.id : null]
  );
  await audit(req, 'loan.apply', 'loan_application', rows[0].id);
  res.status(201).json(rows[0]);
}));

// GET /lending/applications  (ops_admin)
router.get('/applications', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  res.json((await query(`SELECT * FROM loan_applications ORDER BY created_at DESC`)).rows);
}));

// POST /lending/eop/:eopId/approve  (ops_admin) -> the underwriting basis
router.post('/eop/:eopId/approve', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const { rows } = await query(
    `UPDATE eop SET status='APPROVED', approved_by=$2 WHERE id=$1 RETURNING id, status`,
    [req.params.eopId, req.user.sub]
  );
  if (!rows[0]) throw new ApiError(404, 'EOP not found');
  await audit(req, 'eop.approve', 'eop', req.params.eopId);
  res.json(rows[0]);
}));

// POST /lending/applications/:id/approve  (ops_admin) -> gated on an APPROVED EOP
router.post('/applications/:id/approve', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const app = (await query(`SELECT * FROM loan_applications WHERE id=$1`, [req.params.id])).rows[0];
  if (!app) throw new ApiError(404, 'application not found');
  if (app.status !== 'APPLIED') throw new ApiError(409, 'application is not APPLIED');
  const eop = app.eop_id ? (await query(`SELECT status FROM eop WHERE id=$1`, [app.eop_id])).rows[0] : null;
  if (!eop || eop.status !== 'APPROVED') {
    throw new ApiError(409, 'An approved Economics of Production (EOP) is required first', 'EOP_REQUIRED');
  }
  const { rows } = await query(
    `UPDATE loan_applications SET status='APPROVED', approved_by=$2 WHERE id=$1 RETURNING *`,
    [app.id, req.user.sub]
  );
  await audit(req, 'loan.approve', 'loan_application', app.id);
  res.json(rows[0]);
}));

// POST /lending/applications/:id/disburse  (ops_admin) -> loan + repayment schedule
router.post('/applications/:id/disburse', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const out = await withTransaction(async (client) => {
    const app = (await client.query(`SELECT * FROM loan_applications WHERE id=$1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!app) throw new ApiError(404, 'application not found');
    if (app.status !== 'APPROVED') throw new ApiError(409, 'application is not APPROVED');
    const prod = app.product_id ? (await client.query(`SELECT * FROM loan_products WHERE id=$1`, [app.product_id])).rows[0] : null;
    const rate = prod ? Number(prod.interest_rate) : 0.10;
    const tenor = prod ? prod.tenor_months : 6;
    const principal = Number(app.amount);
    const total = round2(principal * (1 + rate));
    const loan = (await client.query(
      `INSERT INTO loans (application_id, farmer_id, principal, interest_rate, tenor_months, total_due)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [app.id, app.farmer_id, principal, rate, tenor, total]
    )).rows[0];
    // equal installments, last one absorbs the rounding remainder
    const monthly = round2(total / tenor);
    const schedule = [];
    for (let i = 1; i <= tenor; i++) {
      const amount = i === tenor ? round2(total - monthly * (tenor - 1)) : monthly;
      const due = new Date(); due.setMonth(due.getMonth() + i);
      const r = (await client.query(
        `INSERT INTO loan_repayments (loan_id, seq, due_date, amount)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [loan.id, i, due.toISOString().slice(0, 10), amount]
      )).rows[0];
      schedule.push(r);
    }
    await client.query(`UPDATE loan_applications SET status='DISBURSED' WHERE id=$1`, [app.id]);
    const fa = (await client.query(`SELECT agent_id FROM farmers WHERE id=$1`, [app.farmer_id])).rows[0];
    if (fa && fa.agent_id) await events.emit(client, {
      userId: fa.agent_id, type: 'loan.disbursed',
      title: 'Loan disbursed',
      body: `A ${total} loan was disbursed for your farmer`,
      data: { loan_id: loan.id, farmer_id: app.farmer_id, total_due: total },
    });
    return { loan, schedule };
  });
  await audit(req, 'loan.disburse', 'loan_application', req.params.id);
  res.json(out);
}));

// POST /lending/repayment/:scheduleId/pay  (ops_admin)
router.post('/repayment/:scheduleId/pay', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const out = await withTransaction(async (client) => {
    const rep = (await client.query(
      `UPDATE loan_repayments SET paid=true, paid_amount=amount, paid_at=now() WHERE id=$1 AND paid=false RETURNING *`,
      [req.params.scheduleId]
    )).rows[0];
    if (!rep) throw new ApiError(409, 'installment not found or already paid');
    const remaining = (await client.query(
      `SELECT COUNT(*)::int AS n FROM loan_repayments WHERE loan_id=$1 AND paid=false`, [rep.loan_id]
    )).rows[0].n;
    if (remaining === 0) {
      await client.query(`UPDATE loans SET status='REPAID' WHERE id=$1`, [rep.loan_id]);
    }
    return { paid: rep.paid, seq: rep.seq, loan_remaining: remaining };
  });
  res.json(out);
}));

// --- collections cycle -----------------------------------------------------
const collections = require('../services/collections');

// GET /lending/loans  (ops) — portfolio list
router.get('/loans', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(`SELECT COUNT(*)::int n FROM loans`)).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  res.json((await query(`SELECT id, farmer_id, principal, total_due, status, disbursed_at FROM loans ORDER BY disbursed_at DESC LIMIT ${limit} OFFSET ${offset}`)).rows);
}));

// GET /lending/loans/:id/statement  (ops) — balance, arrears, schedule
router.get('/loans/:id/statement', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => collections.statement(c, req.params.id)));
}));

// POST /lending/loans/:id/repay { amount, reference }  (ops) — record a repayment
router.post('/loans/:id/repay', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (b.amount == null) throw new ApiError(400, 'amount required');
  const out = await withTransaction((c) => collections.recordPayment(c, req.params.id, b.amount, b.reference));
  await audit(req, 'loan.repay', 'loan', req.params.id, { amount: out.payment, status: out.status });
  res.json(out);
}));

// POST /lending/loans/:id/default  (ops)
router.post('/loans/:id/default', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => collections.markDefaulted(c, req.params.id));
  await audit(req, 'loan.default', 'loan', req.params.id, {});
  res.json(out);
}));

// GET /lending/collections/portfolio  (ops) — portfolio roll-up incl. PAR
router.get('/collections/portfolio', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => collections.portfolio(c)));
}));

module.exports = router;
