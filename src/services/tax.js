// Withholding tax (WHT). Every wallet credit for a commission earning runs
// through creditNetOfTax: if the earner has a non-exempt tax profile, we
// withhold at their rate, credit the NET to the wallet, and log the withholding
// for remittance to FIRS. No profile (or exempt) => full credit, no record.
// This keeps the platform compliant with WHT-at-source on agent/partner income.
const { round2 } = require('./commission');

async function getProfile(client, userId) {
  return (await client.query(`SELECT * FROM tax_profiles WHERE user_id=$1`, [userId])).rows[0] || null;
}

// Credit `gross` to a user's accrual wallet, net of any withholding tax.
// Returns { gross, wht, net, rate }.
async function creditNetOfTax(client, userId, gross, journalId) {
  const prof = await getProfile(client, userId);
  let rate = 0;
  if (prof && !prof.exempt) rate = Number(prof.wht_rate);
  const wht = round2(Number(gross) * rate);
  const net = round2(Number(gross) - wht);
  await client.query(
    `UPDATE wallets SET balance_accrued = balance_accrued + $1, updated_at=now() WHERE user_id=$2`,
    [net, userId]
  );
  if (wht > 0) {
    await client.query(
      `INSERT INTO tax_withholdings (user_id, journal_id, gross_credit, wht_rate, wht_amount, net_amount)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [userId, journalId || null, gross, rate, wht, net]
    );
  }
  return { gross: Number(gross), wht, net, rate };
}

// Total WHT withheld for a user (what the platform must remit on their behalf).
async function withheldFor(client, userId) {
  const r = (await client.query(
    `SELECT COALESCE(SUM(wht_amount),0) AS wht, COALESCE(SUM(net_amount),0) AS net
     FROM tax_withholdings WHERE user_id=$1`, [userId]
  )).rows[0];
  return { total_wht: Number(r.wht), total_net: Number(r.net) };
}

module.exports = { getProfile, creditNetOfTax, withheldFor };
