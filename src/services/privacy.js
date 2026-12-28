// NDPA data-subject rights: access (export) and erasure.
// - export(): assembles every piece of personal data held about a subject,
//   for a Data Subject Access Request fulfilled by the DPO.
// - erase(): the right to erasure — anonymises identifiers in place while
//   LAWFULLY RETAINING financial/tax records (which reference only the opaque
//   user_id, so once the identity is anonymised the retained rows are
//   de-identified). Idempotent.
const { ApiError } = require('../middleware/error');
const nodeCrypto = require('crypto');
const consent = require('./consent');

async function loadUser(client, userId) {
  const u = (await client.query(`SELECT * FROM users WHERE id=$1`, [userId])).rows[0];
  if (!u) throw new ApiError(404, 'Data subject not found');
  return u;
}

// Everything we hold about the subject, returned to an authorised DPO.
async function exportSubject(client, userId) {
  const u = await loadUser(client, userId);
  const one = async (sql) => (await client.query(sql, [userId])).rows;
  return {
    generated_at: new Date().toISOString(),
    subject: {
      id: u.id, login: u.login, full_name: u.full_name, role: u.role, status: u.status,
      territory: u.territory, programme_id: u.programme_id, upline_id: u.upline_id,
      agent_type: u.agent_type, bank_code: u.bank_code, nuban: u.nuban, bvn: u.bvn, nin: u.nin,
      legacy_id: u.legacy_id, created_at: u.created_at,
    },
    onboarding: await one(`SELECT id, login, full_name, phone, email, role, kyc_tier, status, bvn, nin, created_at
                           FROM onboarding_applications WHERE created_user_id=$1 OR login=(SELECT login FROM users WHERE id=$1)`),
    wallet: (await client.query(`SELECT balance_accrued, balance_reserved, balance_available FROM wallets WHERE user_id=$1`, [userId])).rows[0] || null,
    tax_profile: (await client.query(`SELECT tin, kind, wht_rate, exempt FROM tax_profiles WHERE user_id=$1`, [userId])).rows[0] || null,
    tax_withholdings: await one(`SELECT gross_credit, wht_rate, wht_amount, net_amount, created_at FROM tax_withholdings WHERE user_id=$1 ORDER BY created_at`),
    earnings_agent: await one(`SELECT cl.gross_amount, cl.agent_share, cl.created_at FROM commission_ledger cl WHERE cl.agent_id=$1 ORDER BY cl.created_at`),
    earnings_override: await one(`SELECT amount, role, created_at FROM overrides WHERE beneficiary_id=$1 ORDER BY created_at`),
    payouts: await one(`SELECT pi.amount, pi.status, pi.provider_ref, pi.created_at FROM payout_items pi WHERE pi.user_id=$1 ORDER BY pi.created_at`),
    notifications: await one(`SELECT type, title, body, read, created_at FROM notifications WHERE user_id=$1 ORDER BY created_at`),
  };
}

// Anonymise the subject's identifiers. Financial/tax rows are kept (they carry
// only user_id). Returns what was anonymised and what was retained.
async function erase(client, userId, reason) {
  const u = await loadUser(client, userId);
  const already = u.full_name === '[erased]';
  const anonLogin = already ? u.login : `erased-${String(u.id).slice(0, 8)}`;
  const lockHash = nodeCrypto.randomBytes(24).toString('hex');

  await client.query(
    `UPDATE users SET full_name='[erased]', login=$2, bvn=NULL, nin=NULL, bank_code=NULL, nuban=NULL,
        legacy_id=NULL, password_hash=$3, status='disabled' WHERE id=$1`,
    [userId, anonLogin, lockHash]
  );
  await client.query(
    `UPDATE onboarding_applications SET full_name='[erased]', phone=NULL, email=NULL, bvn=NULL, nin=NULL
     WHERE created_user_id=$1`, [userId]
  );
  await client.query(`UPDATE tax_profiles SET tin=NULL WHERE user_id=$1`, [userId]);
  // Erasure implies consent is withdrawn — record it in the consent ledger.
  if (!already) await consent.record(client, {
    subjectType: 'user', subjectId: userId, purpose: 'platform_processing',
    action: 'WITHDRAWN', note: 'erasure: ' + (reason || 'data subject request'),
  });

  const retained = {
    wallet: (await client.query(`SELECT COUNT(*)::int n FROM wallets WHERE user_id=$1`, [userId])).rows[0].n,
    commission_rows: (await client.query(`SELECT COUNT(*)::int n FROM commission_ledger WHERE agent_id=$1`, [userId])).rows[0].n,
    tax_withholdings: (await client.query(`SELECT COUNT(*)::int n FROM tax_withholdings WHERE user_id=$1`, [userId])).rows[0].n,
    payout_items: (await client.query(`SELECT COUNT(*)::int n FROM payout_items WHERE user_id=$1`, [userId])).rows[0].n,
  };
  return { erased: true, already_erased: already, anonymised_login: anonLogin, reason: reason || null, retained_for_legal_basis: retained };
}

module.exports = { exportSubject, erase };
