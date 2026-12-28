// Loan repayment & collections. A payment is applied to the oldest outstanding
// installments in sequence (partial payments allowed), the loan's outstanding
// balance is recomputed, and the loan is marked REPAID once fully collected.
// Overdue is derived from each installment's due_date, so arrears need no batch
// job. Overpayment beyond the outstanding balance is refused.
const { ApiError } = require('../middleware/error');
const events = require('./events');

const round2 = (n) => Math.round(Number(n) * 100) / 100;

async function loanRow(client, loanId) {
  const loan = (await client.query(`SELECT * FROM loans WHERE id=$1`, [loanId])).rows[0];
  if (!loan) throw new ApiError(404, 'Loan not found');
  return loan;
}

async function statement(client, loanId) {
  const loan = await loanRow(client, loanId);
  const installments = (await client.query(
    `SELECT seq, due_date, amount, paid_amount, paid FROM loan_repayments WHERE loan_id=$1 ORDER BY seq`, [loanId]
  )).rows;
  const today = new Date().toISOString().slice(0, 10);
  const totalPaid = round2(installments.reduce((s, r) => s + Number(r.paid_amount), 0));
  const outstanding = round2(Number(loan.total_due) - totalPaid);
  let arrears = 0, nextDue = null;
  const rows = installments.map((r) => {
    const remaining = round2(Number(r.amount) - Number(r.paid_amount));
    const overdue = !r.paid && r.due_date < today;
    if (overdue) arrears = round2(arrears + remaining);
    if (!r.paid && !nextDue) nextDue = r.due_date;
    return { seq: r.seq, due_date: r.due_date, amount: Number(r.amount), paid_amount: Number(r.paid_amount), paid: r.paid, remaining, overdue };
  });
  return {
    loan_id: loanId, status: loan.status, principal: Number(loan.principal), total_due: Number(loan.total_due),
    total_paid: totalPaid, outstanding, arrears, next_due: nextDue, in_arrears: arrears > 0, installments: rows,
  };
}

async function recordPayment(client, loanId, amount, reference) {
  const loan = (await client.query(`SELECT * FROM loans WHERE id=$1 FOR UPDATE`, [loanId])).rows[0];
  if (!loan) throw new ApiError(404, 'Loan not found');
  if (loan.status === 'REPAID') throw new ApiError(409, 'Loan already fully repaid', 'ALREADY_REPAID');
  let pay = round2(amount);
  if (pay <= 0) throw new ApiError(400, 'amount must be positive');

  const st = await statement(client, loanId);
  if (pay > st.outstanding + 0.001) throw new ApiError(409, `Overpayment: outstanding is ${st.outstanding}`, 'OVERPAYMENT');

  const installments = (await client.query(
    `SELECT id, seq, amount, paid_amount FROM loan_repayments WHERE loan_id=$1 AND paid=false ORDER BY seq`, [loanId]
  )).rows;
  let left = pay;
  const allocation = [];
  for (const inst of installments) {
    if (left <= 0) break;
    const due = round2(Number(inst.amount) - Number(inst.paid_amount));
    const applied = round2(Math.min(left, due));
    const newPaid = round2(Number(inst.paid_amount) + applied);
    const fully = newPaid + 0.001 >= Number(inst.amount);
    await client.query(
      `UPDATE loan_repayments SET paid_amount=$1, paid=$2, paid_at=CASE WHEN $2 THEN now() ELSE paid_at END WHERE id=$3`,
      [newPaid, fully, inst.id]
    );
    allocation.push({ seq: inst.seq, applied, fully_paid: fully });
    left = round2(left - applied);
  }
  await client.query(`INSERT INTO loan_payments (loan_id, amount, reference) VALUES ($1,$2,$3)`, [loanId, pay, reference || null]);

  const remaining = (await client.query(
    `SELECT COUNT(*)::int AS n FROM loan_repayments WHERE loan_id=$1 AND paid=false`, [loanId]
  )).rows[0].n;
  if (remaining === 0) {
    await client.query(`UPDATE loans SET status='REPAID' WHERE id=$1`, [loanId]);
    const fa = (await client.query(
      `SELECT f.agent_id FROM farmers f WHERE f.id=$1`, [loan.farmer_id]
    )).rows[0];
    if (fa && fa.agent_id) await events.emit(client, {
      userId: fa.agent_id, type: 'loan.repaid', title: 'Loan fully repaid',
      body: `The loan for your farmer has been fully repaid`, data: { loan_id: loanId },
    });
  }
  const after = await statement(client, loanId);
  return { allocation, payment: pay, outstanding: after.outstanding, status: after.status };
}

async function markDefaulted(client, loanId) {
  const loan = await loanRow(client, loanId);
  if (loan.status !== 'ACTIVE') throw new ApiError(409, `Cannot default a ${loan.status} loan`);
  await client.query(`UPDATE loans SET status='DEFAULTED' WHERE id=$1`, [loanId]);
  return statement(client, loanId);
}

// Portfolio roll-up across all loans.
async function portfolio(client) {
  const loans = (await client.query(`SELECT id, principal, total_due, status FROM loans`)).rows;
  let disbursed = 0, due = 0, collected = 0, outstanding = 0, par = 0;
  let active = 0, repaid = 0, defaulted = 0;
  for (const l of loans) {
    const paid = (await client.query(
      `SELECT COALESCE(SUM(paid_amount),0) AS p FROM loan_repayments WHERE loan_id=$1`, [l.id]
    )).rows[0].p;
    const out = round2(Number(l.total_due) - Number(paid));
    disbursed = round2(disbursed + Number(l.principal));
    due = round2(due + Number(l.total_due));
    collected = round2(collected + Number(paid));
    outstanding = round2(outstanding + out);
    if (l.status === 'ACTIVE') active++;
    else if (l.status === 'REPAID') repaid++;
    else if (l.status === 'DEFAULTED') { defaulted++; par = round2(par + out); }
  }
  return {
    loans: loans.length, active_loans: active, repaid_loans: repaid, defaulted_loans: defaulted,
    total_disbursed: disbursed, total_due: due, total_collected: collected,
    outstanding, portfolio_at_risk: par,
  };
}

module.exports = { statement, recordPayment, markDefaulted, portfolio };
