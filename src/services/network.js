// Referral / override network. Walks the agent's upline chain and pays the
// Ambassador and Super-Agent their override shares into real wallets; a missing
// upline is held in pending_upline_accounts (never dropped). Called at execute.

async function resolveUpline(client, agentId) {
  const a = (await client.query(`SELECT upline_id FROM users WHERE id = $1`, [agentId])).rows[0];
  const ambassadorId = a && a.upline_id ? a.upline_id : null;
  let superAgentId = null;
  if (ambassadorId) {
    const amb = (await client.query(`SELECT upline_id FROM users WHERE id = $1`, [ambassadorId])).rows[0];
    superAgentId = amb && amb.upline_id ? amb.upline_id : null;
  }
  return { ambassadorId, superAgentId };
}

const tax = require('./tax');

async function creditOrHold(client, beneficiaryId, role, fromAgentId, ledgerId, amount) {
  if (beneficiaryId) {
    // Override income is also withheld at source where the upline has a profile.
    await tax.creditNetOfTax(client, beneficiaryId, amount, null);
    await client.query(
      `INSERT INTO overrides (beneficiary_id, role, from_agent_id, ledger_id, amount)
       VALUES ($1,$2,$3,$4,$5)`,
      [beneficiaryId, role, fromAgentId, ledgerId, amount]
    );
  } else {
    await client.query(
      `INSERT INTO pending_upline_accounts (role, balance) VALUES ($1,$2)`,
      [role, amount]
    );
  }
}

// Pay the Ambassador and Super-Agent overrides for one settled activation.
async function payUpline(client, agentId, ledger) {
  const { ambassadorId, superAgentId } = await resolveUpline(client, agentId);
  await creditOrHold(client, ambassadorId, 'ambassador', agentId, ledger.id, ledger.ambassador_share);
  await creditOrHold(client, superAgentId, 'super_agent', agentId, ledger.id, ledger.super_agent_share);
}

module.exports = { resolveUpline, payUpline };
