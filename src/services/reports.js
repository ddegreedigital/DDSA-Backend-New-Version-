// Statements & reporting. Read-only aggregations over the authoritative ledgers
// (commission_ledger, overrides, tax_withholdings, payout_* , escrow) so the
// platform is auditable from the outside. "Realised" figures count only
// activations that reached the WALLET stage (i.e. actually executed).
const escrow = require('./escrow');

const n = (x) => Number(x) || 0;

// Per-earner statement: what they earned, what was withheld, what they were paid.
async function earnerStatement(client, userId) {
  const user = (await client.query(`SELECT id, login, full_name, role FROM users WHERE id=$1`, [userId])).rows[0];
  if (!user) return null;
  const agentEarn = (await client.query(
    `SELECT COALESCE(SUM(cl.agent_share),0) AS gross, COUNT(*) AS activations
     FROM commission_ledger cl JOIN settlement_journal sj ON sj.ledger_id=cl.id
     WHERE cl.agent_id=$1 AND sj.stage='WALLET'`, [userId]
  )).rows[0];
  const override = (await client.query(
    `SELECT COALESCE(SUM(amount),0) AS income, COUNT(*) AS n FROM overrides WHERE beneficiary_id=$1`, [userId]
  )).rows[0];
  const wht = (await client.query(
    `SELECT COALESCE(SUM(wht_amount),0) AS wht FROM tax_withholdings WHERE user_id=$1`, [userId]
  )).rows[0];
  const paid = (await client.query(
    `SELECT COALESCE(SUM(pi.amount),0) AS paid FROM payout_items pi
     JOIN payout_batches pb ON pb.id=pi.batch_id WHERE pi.user_id=$1 AND pb.status='EXECUTED'`, [userId]
  )).rows[0];
  const wallet = (await client.query(
    `SELECT balance_accrued, balance_reserved, balance_available FROM wallets WHERE user_id=$1`, [userId]
  )).rows[0] || { balance_accrued: 0, balance_reserved: 0, balance_available: 0 };

  const gross = n(agentEarn.gross) + n(override.income);
  return {
    earner: { id: user.id, login: user.login, name: user.full_name, role: user.role },
    activations: Number(agentEarn.activations),
    agent_earnings: n(agentEarn.gross),
    override_income: n(override.income),
    override_count: Number(override.n),
    gross_earned: gross,
    wht_withheld: n(wht.wht),
    net_earned: Math.round((gross - n(wht.wht)) * 100) / 100,
    paid_out: n(paid.paid),
    wallet: {
      accrued: n(wallet.balance_accrued),
      reserved: n(wallet.balance_reserved),
      available: n(wallet.balance_available),
    },
  };
}

// Programme-level financial summary (ops / sponsor-facing).
async function programmeSummary(client, programmeId) {
  const prog = (await client.query(`SELECT * FROM programmes WHERE programme_id=$1`, [programmeId])).rows[0];
  if (!prog) return null;
  const c = (await client.query(
    `SELECT COUNT(*) AS activations,
            COALESCE(SUM(cl.gross_amount),0) AS gross,
            COALESCE(SUM(cl.agent_share),0) AS agent,
            COALESCE(SUM(cl.ambassador_share),0) AS ambassador,
            COALESCE(SUM(cl.super_agent_share),0) AS super_agent,
            COALESCE(SUM(cl.ddsa_share),0) AS ddsa,
            COALESCE(SUM(cl.gam_pool_share),0) AS gam_pool
     FROM commission_ledger cl JOIN settlement_journal sj ON sj.ledger_id=cl.id
     WHERE cl.programme_id=$1 AND sj.stage='WALLET'`, [programmeId]
  )).rows[0];
  const wht = (await client.query(
    `SELECT COALESCE(SUM(tw.wht_amount),0) AS wht FROM tax_withholdings tw
     JOIN settlement_journal sj ON sj.id=tw.journal_id WHERE sj.programme_id=$1`, [programmeId]
  )).rows[0];
  const esc = await escrow.reconcile(client, programmeId);
  return {
    programme: { id: prog.programme_id, name: prog.name, sector: prog.sector, model: prog.processing_model },
    realised_activations: Number(c.activations),
    gross_collected: n(c.gross),
    commission: {
      agent: n(c.agent), ambassador: n(c.ambassador), super_agent: n(c.super_agent),
      ddsa: n(c.ddsa), gam_pool: n(c.gam_pool),
    },
    wht_withheld: n(wht.wht),
    escrow: { collected: n(esc.collected), disbursed: n(esc.disbursed), balance: n(esc.balance), balanced: esc.balanced },
  };
}

// Platform-wide roll-up.
async function platformSummary(client) {
  const realised = (await client.query(
    `SELECT COUNT(*) AS activations, COALESCE(SUM(cl.gross_amount),0) AS gross
     FROM commission_ledger cl JOIN settlement_journal sj ON sj.ledger_id=cl.id WHERE sj.stage='WALLET'`
  )).rows[0];
  const whtW = (await client.query(`SELECT COALESCE(SUM(wht_amount),0) AS w FROM tax_withholdings`)).rows[0];
  const whtR = (await client.query(
    `SELECT COALESCE(SUM(tw.wht_amount),0) AS w FROM tax_withholdings tw
     JOIN payout_batches pb ON pb.id=tw.remitted_batch_id WHERE pb.status='EXECUTED'`
  )).rows[0];
  const paid = (await client.query(
    `SELECT COALESCE(SUM(pi.amount),0) AS p FROM payout_items pi
     JOIN payout_batches pb ON pb.id=pi.batch_id WHERE pb.status='EXECUTED' AND pb.kind='agent_payout'`
  )).rows[0];
  const pending = (await client.query(
    `SELECT COALESCE(SUM(balance_accrued + balance_reserved),0) AS p FROM wallets`
  )).rows[0];
  return {
    realised_activations: Number(realised.activations),
    gross_collected: n(realised.gross),
    agent_payouts_executed: n(paid.p),
    wht: { withheld: n(whtW.w), remitted: n(whtR.w), outstanding: Math.round((n(whtW.w) - n(whtR.w)) * 100) / 100 },
    pending_in_wallets: n(pending.p),
  };
}

module.exports = { earnerStatement, programmeSummary, platformSummary };
