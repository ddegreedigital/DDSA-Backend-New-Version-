// Onboarding & KYC submission. Turns a recruited applicant into a real,
// active user account once their KYC is complete for the chosen tier and the
// review chain (Team Lead verify -> Group Lead approve) clears it.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { ApiError } = require('../middleware/error');
const events = require('./events');

// Mask NUBAN/BVN/NIN-style PII for responses (keep last 4).
function maskPII(v) {
  if (!v) return v;
  const s = String(v);
  return s.length <= 4 ? '****' : '****' + s.slice(-4);
}
function maskApp(a) {
  if (!a) return a;
  return { ...a, bvn: maskPII(a.bvn), nin: maskPII(a.nin) };
}

async function apply(client, data, recruiterId) {
  const tier = (await client.query(`SELECT code FROM kyc_tiers WHERE code=$1`, [data.kyc_tier])).rows[0];
  if (!tier) throw new ApiError(400, 'Unknown kyc_tier');
  if (!data.login || !data.full_name) throw new ApiError(400, 'login and full_name required');
  const dup = (await client.query(`SELECT 1 FROM users WHERE login=$1`, [data.login])).rowCount;
  if (dup) throw new ApiError(409, 'login already taken');
  // An agent recruited by an ambassador defaults to sitting under that recruiter.
  const upline = data.proposed_upline_id || recruiterId || null;
  const row = (await client.query(
    `INSERT INTO onboarding_applications
       (login, full_name, phone, email, role, proposed_upline_id, programme_id, territory, bvn, nin, kyc_tier)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [data.login, data.full_name, data.phone || null, data.email || null, data.role || 'agent',
     upline, data.programme_id || null, data.territory || null, data.bvn || null, data.nin || null, data.kyc_tier]
  )).rows[0];
  return maskApp(row);
}

async function addDocument(client, appId, document, reference) {
  const app = (await client.query(`SELECT status FROM onboarding_applications WHERE id=$1`, [appId])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  if (app.status !== 'SUBMITTED') throw new ApiError(409, `Cannot add documents to a ${app.status} application`);
  await client.query(
    `INSERT INTO onboarding_documents (application_id, document, reference) VALUES ($1,$2,$3)
     ON CONFLICT (application_id, document) DO UPDATE SET reference=EXCLUDED.reference`,
    [appId, document, reference || null]
  );
  return { document, reference };
}

// Documents still outstanding for the application's tier.
async function missingDocs(client, appId) {
  const app = (await client.query(`SELECT kyc_tier FROM onboarding_applications WHERE id=$1`, [appId])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  const required = (await client.query(
    `SELECT document FROM kyc_requirements WHERE tier=$1 AND required=true`, [app.kyc_tier]
  )).rows.map((r) => r.document);
  const have = (await client.query(
    `SELECT document FROM onboarding_documents WHERE application_id=$1`, [appId]
  )).rows.map((r) => r.document);
  return required.filter((d) => !have.includes(d));
}

async function verify(client, appId, reviewerId) {
  const app = (await client.query(`SELECT * FROM onboarding_applications WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  if (app.status !== 'SUBMITTED') throw new ApiError(409, `Cannot verify a ${app.status} application`);
  const missing = await missingDocs(client, appId);
  if (missing.length) throw new ApiError(409, `KYC incomplete for ${app.kyc_tier}: missing ${missing.join(', ')}`, 'KYC_INCOMPLETE');
  const row = (await client.query(
    `UPDATE onboarding_applications SET status='VERIFIED', reviewed_by=$1 WHERE id=$2 RETURNING *`, [reviewerId, appId]
  )).rows[0];
  return maskApp(row);
}

async function approve(client, appId, approverId) {
  const app = (await client.query(`SELECT * FROM onboarding_applications WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  if (app.status !== 'VERIFIED') throw new ApiError(409, 'Application must be VERIFIED before approval', 'NOT_VERIFIED');
  if ((await client.query(`SELECT 1 FROM users WHERE login=$1`, [app.login])).rowCount)
    throw new ApiError(409, 'login already taken');
  // One-time password, returned once; the member resets it on first login (future work).
  const tempPassword = crypto.randomUUID().slice(0, 12);
  const hash = await bcrypt.hash(tempPassword, 10);
  const user = (await client.query(
    `INSERT INTO users (login, full_name, role, territory, programme_id, upline_id, password_hash, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'active') RETURNING id, login, role`,
    [app.login, app.full_name, app.role, app.territory, app.programme_id, app.proposed_upline_id, hash]
  )).rows[0];
  await client.query(`INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [user.id]);
  await client.query(
    `UPDATE onboarding_applications SET status='APPROVED', reviewed_by=$1, created_user_id=$2 WHERE id=$3`,
    [approverId, user.id, appId]
  );
  if (app.proposed_upline_id) await events.emit(client, {
    userId: app.proposed_upline_id, type: 'onboarding.approved',
    title: 'Your recruit was approved',
    body: `${app.full_name} (${app.role}) is now active in your network`,
    data: { application_id: appId, user_id: user.id, login: user.login },
  });
  const row = (await client.query(`SELECT * FROM onboarding_applications WHERE id=$1`, [appId])).rows[0];
  return { ...maskApp(row), temp_password: tempPassword, user };
}

async function reject(client, appId, reviewerId) {
  const app = (await client.query(`SELECT * FROM onboarding_applications WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  if (app.status === 'APPROVED') throw new ApiError(409, 'Cannot reject an approved application');
  const row = (await client.query(
    `UPDATE onboarding_applications SET status='REJECTED', reviewed_by=$1 WHERE id=$2 RETURNING *`, [reviewerId, appId]
  )).rows[0];
  return maskApp(row);
}

module.exports = { apply, addDocument, missingDocs, verify, approve, reject, maskApp };
