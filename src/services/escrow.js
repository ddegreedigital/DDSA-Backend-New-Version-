// Escrow + reconciliation. Collected partner funds are held in escrow per
// programme: credited at confirm-collection, debited at execute. Reconciliation
// checks balance == collected - disbursed and surfaces any bank break.
const { ApiError } = require('../middleware/error');
const { round2 } = require('./commission');

async function ensureAccount(client, programmeId) {
  await client.query(
    `INSERT INTO escrow_accounts (programme_id, balance) VALUES ($1,0)
     ON CONFLICT (programme_id) DO NOTHING`,
    [programmeId]
  );
}

async function credit(client, programmeId, amount, journalId, note) {
  await ensureAccount(client, programmeId);
  await client.query(
    `UPDATE escrow_accounts SET balance = balance + $1, updated_at = now() WHERE programme_id = $2`,
    [amount, programmeId]
  );
  await client.query(
    `INSERT INTO escrow_entries (programme_id, journal_id, direction, amount, note)
     VALUES ($1,$2,'in',$3,$4)`,
    [programmeId, journalId || null, amount, note || 'collection']
  );
}

async function debit(client, programmeId, amount, journalId, note) {
  await ensureAccount(client, programmeId);
  const bal = Number((await client.query(
    `SELECT balance FROM escrow_accounts WHERE programme_id = $1`, [programmeId]
  )).rows[0].balance);
  if (bal + 1e-9 < Number(amount)) {
    throw new ApiError(409, 'Escrow short of collected funds', 'ESCROW_SHORT');
  }
  await client.query(
    `UPDATE escrow_accounts SET balance = balance - $1, updated_at = now() WHERE programme_id = $2`,
    [amount, programmeId]
  );
  await client.query(
    `INSERT INTO escrow_entries (programme_id, journal_id, direction, amount, note)
     VALUES ($1,$2,'out',$3,$4)`,
    [programmeId, journalId || null, amount, note || 'settlement']
  );
}

// A bank statement line that does not match our ledger — moves the balance and
// is what reconciliation surfaces as a break.
async function bankAdjust(client, programmeId, amount, note) {
  await ensureAccount(client, programmeId);
  await client.query(
    `UPDATE escrow_accounts SET balance = balance + $1, updated_at = now() WHERE programme_id = $2`,
    [amount, programmeId]
  );
  await client.query(
    `INSERT INTO escrow_entries (programme_id, direction, amount, note)
     VALUES ($1,'bank_adjust',$2,$3)`,
    [programmeId, amount, note || 'bank adjustment']
  );
}

async function sumDir(client, programmeId, dir) {
  return Number((await client.query(
    `SELECT COALESCE(SUM(amount),0) s FROM escrow_entries WHERE programme_id=$1 AND direction=$2`,
    [programmeId, dir]
  )).rows[0].s);
}

async function reconcile(client, programmeId) {
  const collected = await sumDir(client, programmeId, 'in');
  const disbursed = await sumDir(client, programmeId, 'out');
  const balRow = (await client.query(`SELECT balance FROM escrow_accounts WHERE programme_id=$1`, [programmeId])).rows[0];
  const balance = balRow ? Number(balRow.balance) : 0;
  const ledgerGross = Number((await client.query(
    `SELECT COALESCE(SUM(gross_amount),0) s FROM commission_ledger WHERE programme_id=$1`, [programmeId]
  )).rows[0].s);
  const breakAmount = round2(balance - (collected - disbursed));
  return {
    programme_id: programmeId,
    collected: round2(collected),
    disbursed: round2(disbursed),
    balance: round2(balance),
    ledger_gross: round2(ledgerGross),
    balanced: Math.abs(breakAmount) < 0.005,
    break_amount: breakAmount,
  };
}

module.exports = { ensureAccount, credit, debit, bankAdjust, reconcile };
