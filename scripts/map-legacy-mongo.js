// Maps a 2025 DDSA MongoDB `users` collection export into the import-legacy.js
// input contract. Run it on a mongoexport of your users collection, then feed
// the output to import-legacy.js. PII never leaves your environment.
//
//   mongoexport --uri "<mongo>" --collection users --jsonArray --out users.json
//   node scripts/map-legacy-mongo.js users.json > legacy-contract.json
//   node scripts/import-legacy.js legacy-contract.json            # dry run
//   node scripts/import-legacy.js legacy-contract.json --commit   # write
//
// Legacy -> new mapping (from database/schemas/user.schema.ts):
//   _id                         -> legacy_id (also used to resolve uplines)
//   platform_id                 -> login (deduped if needed)
//   first_name + last_name      -> full_name  (else businessName)
//   role  Agent/Ambassador/Super Agent -> agent / ambassador / super_agent
//         Admin                 -> skipped by default (pass --admins=ops to map to ops_admin)
//   who_referred_you.userID     -> upline_legacy_id (the referral chain)
//   mobile, email               -> phone, email
//   agent_type Field/Shop       -> agent_type
//   verification_details.documents[BVN|NIN].id_number -> bvn / nin
//   primary bank_account        -> bank_code (sort_code), nuban (account_number)
const fs = require('fs');

const oid = (v) => (v && typeof v === 'object' ? (v.$oid || v._id || null) : v);
const ROLE_MAP = { 'Agent': 'agent', 'Ambassador': 'ambassador', 'Super Agent': 'super_agent' };

function loadDocs(file) {
  if (!file) throw new Error('usage: node scripts/map-legacy-mongo.js <mongo-users-export.json> [referrals-export.json]');
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw[0] === '[') return JSON.parse(raw);                 // --jsonArray
  if (raw[0] === '{' && raw.includes('"users"')) return JSON.parse(raw).users;
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)); // NDJSON
}

// Optional: a referrals-collection export, so a user who only has a
// referral_code (no who_referred_you.userID) can still be linked to their upline.
function loadReferralIndex(file) {
  if (!file) return null;
  const raw = fs.readFileSync(file, 'utf8').trim();
  const docs = raw[0] === '[' ? JSON.parse(raw)
    : raw[0] === '{' ? (JSON.parse(raw).referrals || JSON.parse(raw))
      : raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const byCode = new Map();
  for (const r of docs) if (r.referral_code) byCode.set(r.referral_code, oid(r.userID));
  return byCode;
}

function docFrom(u, referralIndex) {
  const id = oid(u._id);
  const fullName = [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.businessName || null;
  const docs = (u.verification_details && u.verification_details.documents) || [];
  const findDoc = (name) => { const d = docs.find((x) => x.document_name === name); return d && (d.id_number || d.document_value); };
  const primaryBank = (u.bank_accounts || []).find((b) => b.is_primary) || (u.bank_accounts || [])[0] || {};
  // Upline: prefer the stored userID; fall back to resolving the referral_code.
  let upline = oid(u.who_referred_you && u.who_referred_you.userID) || null;
  const refCode = u.who_referred_you && u.who_referred_you.referral_code;
  if (!upline && refCode && referralIndex) upline = referralIndex.get(refCode) || null;
  return {
    legacy_id: id,
    _platform_id: u.platform_id,
    login: u.platform_id || (u.email ? String(u.email).split('@')[0] : null),
    full_name: fullName,
    role: ROLE_MAP[u.role],
    _rawRole: u.role,
    upline_legacy_id: upline,
    phone: u.mobile || null,
    email: u.email || null,
    agent_type: u.agent_type || null,
    // Inactive legacy members come in disabled, not active.
    status: u.is_active === false ? 'disabled' : 'active',
    bvn: findDoc('BVN') || null,
    nin: findDoc('NIN') || null,
    bank_code: primaryBank.sort_code || null,
    nuban: primaryBank.account_number || null,
  };
}

function main() {
  const args = process.argv.slice(2);
  const positional = args.filter((a) => !a.startsWith('--'));
  const file = positional[0];
  const referralsFile = positional[1];
  const adminsAsOps = args.includes('--admins=ops');
  const docs = loadDocs(file);
  const referralIndex = loadReferralIndex(referralsFile);

  const out = [];
  const stats = { total: docs.length, mapped: 0, admins: 0, skipped_no_role: 0, missing_login: 0, uplinked: 0, disabled: 0, logins: new Map() };

  for (const u of docs) {
    if (u.role === 'Admin') {
      stats.admins++;
      if (!adminsAsOps) continue;
    }
    const d = docFrom(u, referralIndex);
    if (u.role === 'Admin' && adminsAsOps) d.role = 'ops_admin';
    if (!d.role) { stats.skipped_no_role++; continue; }
    if (!d.login) { stats.missing_login++; continue; }
    // dedupe logins deterministically (platform_id can collide)
    const n = stats.logins.get(d.login) || 0;
    stats.logins.set(d.login, n + 1);
    if (n > 0) d.login = `${d.login}-${n}`;
    if (d.upline_legacy_id) stats.uplinked++;
    if (d.status === 'disabled') stats.disabled++;
    delete d._platform_id; delete d._rawRole;
    out.push(d);
    stats.mapped++;
  }

  process.stdout.write(JSON.stringify({ users: out }, null, 2) + '\n');
  console.error(`[map] in ${stats.total} docs -> ${stats.mapped} mapped; ${stats.uplinked} with an upline; `
    + `${stats.disabled} disabled; ${stats.admins} admins ${adminsAsOps ? 'mapped to ops_admin' : 'skipped'}; `
    + `${stats.skipped_no_role} unknown-role skipped; ${stats.missing_login} missing-login skipped`
    + `${referralIndex ? ` (referral index: ${referralIndex.size} codes)` : ''}`);
}

main();
