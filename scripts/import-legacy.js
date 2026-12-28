// Legacy data import adapter — migrates a prior system's network roster into
// the DDSA schema: super-agents, ambassadors and agents, with the upline links
// rebuilt and a wallet opened for each. Idempotent via users.legacy_id, so it
// is safe to re-run. NDPA-aware: raw BVN/NIN are never printed (logs are
// masked), and this script is meant to be run WHERE THE DATA LIVES, so PII
// never transits a chat or leaves your environment.
//
// Usage:  DATABASE_URL=... node scripts/import-legacy.js <file.json> [--commit]
//   Without --commit it runs a DRY RUN (validates + reports, writes nothing).
//
// Input JSON shape (map your old export to this — the only contract you must meet):
//   { "users": [
//       { "legacy_id": "SA-001", "login": "super.ade", "full_name": "Ade S.",
//         "role": "super_agent" },
//       { "legacy_id": "AMB-014", "login": "amb.bola", "full_name": "Bola A.",
//         "role": "ambassador", "upline_legacy_id": "SA-001",
//         "phone": "080...", "email": "a@b.com" },
//       { "legacy_id": "AG-220", "login": "agent.chidi", "full_name": "Chidi O.",
//         "role": "agent", "upline_legacy_id": "AMB-014",
//         "programme_id": "AGRIC-DEMO-001", "territory": "LGA-001",
//         "bvn": "...", "nin": "...", "bank_code": "214", "nuban": "0123456789" }
//   ] }
const fs = require('fs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Pool } = require('pg');

const ROLES = ['super_agent', 'ambassador', 'agent'];
const ORDER = { super_agent: 0, ambassador: 1, agent: 2 }; // insert uplines first
const mask = (v) => (!v ? v : (String(v).length <= 4 ? '****' : '****' + String(v).slice(-4)));

function loadInput(file) {
  if (!file) throw new Error('give the input JSON file path');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const users = Array.isArray(data) ? data : data.users;
  if (!Array.isArray(users)) throw new Error('input must be an array or { users: [...] }');
  return users;
}

function validate(users) {
  const errors = [];
  const byLegacy = new Map();
  for (const [idx, u] of users.entries()) {
    const at = `#${idx} (${u.legacy_id || u.login || 'unknown'})`;
    if (!u.legacy_id) errors.push(`${at}: missing legacy_id`);
    if (!u.login) errors.push(`${at}: missing login`);
    if (!u.full_name) errors.push(`${at}: missing full_name`);
    if (!ROLES.includes(u.role)) errors.push(`${at}: role must be one of ${ROLES.join(', ')}`);
    if (u.legacy_id) { if (byLegacy.has(u.legacy_id)) errors.push(`${at}: duplicate legacy_id`); byLegacy.set(u.legacy_id, u); }
  }
  // upline references must resolve within the file (or be already imported — checked at write time)
  for (const u of users) {
    if (u.upline_legacy_id && !byLegacy.has(u.upline_legacy_id)) {
      u._uplineExternal = true; // may already exist in the DB; verified during import
    }
  }
  return { errors, byLegacy };
}

async function main() {
  const args = process.argv.slice(2);
  const commit = args.includes('--commit');
  const file = args.find((a) => !a.startsWith('--'));
  const users = loadInput(file);
  const { errors } = validate(users);

  const counts = { super_agent: 0, ambassador: 0, agent: 0 };
  users.forEach((u) => { if (ROLES.includes(u.role)) counts[u.role]++; });
  console.log(`[import] ${users.length} records: ${counts.super_agent} super-agents, ${counts.ambassador} ambassadors, ${counts.agent} agents`);
  if (errors.length) {
    console.error(`[import] ${errors.length} validation error(s):`);
    errors.slice(0, 50).forEach((e) => console.error('  - ' + e));
    process.exit(1);
  }
  if (!commit) {
    console.log('[import] DRY RUN ok — input is valid. Re-run with --commit to write.');
    console.log('[import] sample (masked):', users.slice(0, 2).map((u) => ({ legacy_id: u.legacy_id, login: u.login, role: u.role, bvn: mask(u.bvn), nin: mask(u.nin) })));
    return;
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const legacyToId = new Map();
  const result = { created: 0, skipped: 0, credentials: [], unresolved_uplines: [] };
  try {
    await client.query('BEGIN');
    const ordered = [...users].sort((a, b) => ORDER[a.role] - ORDER[b.role]);
    for (const u of ordered) {
      // already imported?
      const existing = (await client.query('SELECT id FROM users WHERE legacy_id=$1', [u.legacy_id])).rows[0];
      if (existing) { legacyToId.set(u.legacy_id, existing.id); result.skipped++; continue; }

      // resolve upline (from this run, or an earlier import)
      let uplineId = null;
      if (u.upline_legacy_id) {
        uplineId = legacyToId.get(u.upline_legacy_id)
          || (await client.query('SELECT id FROM users WHERE legacy_id=$1', [u.upline_legacy_id])).rows[0]?.id || null;
        if (!uplineId) result.unresolved_uplines.push({ legacy_id: u.legacy_id, upline_legacy_id: u.upline_legacy_id });
      }

      const tempPassword = crypto.randomUUID().slice(0, 12);
      const hash = await bcrypt.hash(tempPassword, 10);
      const status = u.status === 'disabled' ? 'disabled' : 'active';
      const row = (await client.query(
        `INSERT INTO users (login, full_name, role, territory, programme_id, upline_id,
            bvn, nin, bank_code, nuban, agent_type, legacy_id, password_hash, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [u.login, u.full_name, u.role, u.territory || null, u.programme_id || null, uplineId,
         u.bvn || null, u.nin || null, u.bank_code || null, u.nuban || null, u.agent_type || null, u.legacy_id, hash, status]
      )).rows[0];
      await client.query('INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [row.id]);
      legacyToId.set(u.legacy_id, row.id);
      result.created++;
      result.credentials.push({ login: u.login, temp_password: tempPassword });
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[import] rolled back:', e.message);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }

  console.log(`[import] done: created ${result.created}, skipped ${result.skipped} (already imported)`);

  // Post-import verification: count imported members by role so you can
  // reconcile against the source totals before go-live.
  const vpool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const byRole = (await vpool.query(
      `SELECT role, COUNT(*)::int n, COUNT(*) FILTER (WHERE status='disabled')::int disabled
       FROM users WHERE legacy_id IS NOT NULL GROUP BY role ORDER BY role`
    )).rows;
    const linked = (await vpool.query(
      `SELECT COUNT(*)::int n FROM users WHERE legacy_id IS NOT NULL AND upline_id IS NOT NULL`
    )).rows[0].n;
    console.log('[import] verification — imported members now in the system:');
    byRole.forEach((r) => console.log(`  - ${r.role}: ${r.n}${r.disabled ? ` (${r.disabled} disabled)` : ''}`));
    console.log(`  - with upline linked: ${linked}`);
  } finally { await vpool.end(); }

  if (result.unresolved_uplines.length) {
    console.warn(`[import] ${result.unresolved_uplines.length} record(s) had an upline not found (imported without an upline link):`);
    result.unresolved_uplines.slice(0, 20).forEach((r) => console.warn(`  - ${r.legacy_id} -> ${r.upline_legacy_id}`));
  }
  // One-time passwords are sensitive — write them to a file, not stdout, when writing many.
  if (result.credentials.length) {
    const out = `legacy-import-credentials-${Date.now()}.json`;
    fs.writeFileSync(out, JSON.stringify(result.credentials, null, 2));
    console.log(`[import] ${result.credentials.length} one-time passwords written to ${out} (distribute securely, then delete)`);
  }
}

main().catch((e) => { console.error('[import] error:', e.message); process.exit(1); });
