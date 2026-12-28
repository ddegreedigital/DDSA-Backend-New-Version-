// Settlement pipeline, shared by every processing model. The single hard rule:
// execution is gated on collection.
// Stages: PROCESSING -> ALLOCATED -> RESERVED -> COLLECTION_CONFIRMED -> EXECUTED -> WALLET
//
// Execute accrues the agent share (net of tax) to wallet.balance_accrued. Actual
// payout is a separate, approved step via payout batches, which route through the
// configured disbursement provider (cashless or FCMB).

const { STAGE, STAGE_FROM } = require('../lib/status');
const { ApiError } = require('../middleware/error');
const network = require('./network');
const risk = require('./risk');
const escrow = require('./escrow');
const tax = require('./tax');
const events = require('./events');

function assertStage(current, allowed, what) {
  if (!allowed.includes(current)) {
    throw new ApiError(409, `Cannot ${what} from stage ${current}`, 'BAD_STAGE');
  }
}

async function getJournalBySource(client, sourceType, sourceId) {
  const { rows } = await client.query(
    `SELECT * FROM settlement_journal WHERE source_type=$1 AND source_id=$2
     ORDER BY created_at DESC LIMIT 1`,
    [sourceType, sourceId]
  );
  return rows[0] || null;
}

async function getJournalById(client, id) {
  const { rows } = await client.query(`SELECT * FROM settlement_journal WHERE id=$1`, [id]);
  return rows[0] || null;
}

// Open the journal at PROCESSING (called by the CSPE orchestrator on activation).
async function open(client, { agentId, programmeId, sourceType, sourceId, farmerId, ledgerId }) {
  const { rows } = await client.query(
    `INSERT INTO settlement_journal
       (agent_id, programme_id, source_type, source_id, farmer_id, ledger_id, stage)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [agentId, programmeId, sourceType, sourceId, farmerId || null, ledgerId, STAGE.PROCESSING]
  );
  return rows[0];
}

async function allocate(client, journal) {
  assertStage(journal.stage, STAGE_FROM.allocate, 'allocate');
  const ref = `STL-${journal.id.slice(0, 8)}`;
  const { rows } = await client.query(
    `UPDATE settlement_journal SET stage=$1, settlement_ref=$2, updated_at=now()
     WHERE id=$3 RETURNING *`,
    [STAGE.ALLOCATED, ref, journal.id]
  );
  return rows[0];
}

async function reserve(client, journal) {
  assertStage(journal.stage, STAGE_FROM.reserve, 'reserve');
  const { rows } = await client.query(
    `UPDATE settlement_journal SET stage=$1, updated_at=now() WHERE id=$2 RETURNING *`,
    [STAGE.RESERVED, journal.id]
  );
  return rows[0];
}

async function confirmCollection(client, journal, { reference, collectionAcct, clearingAcct }) {
  assertStage(journal.stage, STAGE_FROM.confirmCollection, 'confirm collection');
  // Collected partner funds go into escrow for this programme.
  const g = (await client.query(`SELECT gross_amount FROM commission_ledger WHERE id=$1`, [journal.ledger_id])).rows[0];
  if (g) await escrow.credit(client, journal.programme_id, g.gross_amount, journal.id);
  const financeJournal = `FJ-${journal.id.slice(0, 8)}`;
  const { rows } = await client.query(
    `UPDATE settlement_journal
       SET stage=$1, collection_ref=$2, collection_acct=$3, clearing_acct=$4,
           finance_journal=$5, updated_at=now()
     WHERE id=$6 RETURNING *`,
    [STAGE.COLLECTION_CONFIRMED, reference, collectionAcct, clearingAcct, financeJournal, journal.id]
  );
  return rows[0];
}

// The gate. Refuses unless collection has been confirmed. Pays the agent on the
// journal (any model), holds the upline shares pending real accounts.
async function execute(client, journal, { cashless, ledger, payments }) {
  assertStage(journal.stage, STAGE_FROM.execute, 'execute'); // << collection gate

  // Risk screen: a 'block' rule holds the payout for review (flag recorded).
  const screen = await risk.evaluate(client, {
    amount: ledger.gross_amount, subjectType: 'journal', subjectId: journal.id,
  });
  if (screen.blocked) throw new ApiError(409, 'Settlement held for fraud review', 'FRAUD_HOLD');

  // Release the collected funds from escrow as the split is disbursed.
  await escrow.debit(client, journal.programme_id, ledger.gross_amount, journal.id);

  // Credit the agent their share, net of withholding tax (logged for remittance).
  const credit = await tax.creditNetOfTax(client, journal.agent_id, ledger.agent_share, journal.id);
  await events.emit(client, {
    userId: journal.agent_id, type: 'settlement.executed',
    title: 'Settlement executed',
    body: `${credit.net} credited to your wallet (net of ${credit.wht} tax)`,
    data: { journal_id: journal.id, programme_id: journal.programme_id, net: credit.net, wht: credit.wht },
  });
  // Pay the upline (Ambassador, Super-Agent) their overrides to real wallets,
  // or hold them if the upline account does not exist yet.
  await network.payUpline(client, journal.agent_id, ledger);

  // Disbursement is handled exclusively by approved payout batches (which route
  // through the chosen provider), so execute only accrues the earning here.
  const paidOut = false;

  const { rows } = await client.query(
    `UPDATE settlement_journal SET stage=$1, updated_at=now() WHERE id=$2 RETURNING *`,
    [STAGE.WALLET, journal.id]
  );
  return { journal: rows[0], paidOut };
}

module.exports = {
  getJournalBySource, getJournalById, open, allocate, reserve, confirmCollection, execute,
};
