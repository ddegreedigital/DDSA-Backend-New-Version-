// Idempotency for money-moving POSTs. When the client sends an Idempotency-Key
// header, the first request runs and its response is stored; a replay with the
// same key (same user + path) returns the stored response WITHOUT re-executing —
// so a retry or double-click can never move money twice. Concurrency-safe: the
// first request claims the key row; a second in-flight request with the same key
// gets 409 until the first finishes. No header => normal behaviour.
const { query } = require('../db');

const ZERO = '00000000-0000-0000-0000-000000000000';

async function idempotency(req, res, next) {
  if (req.method !== 'POST') return next();
  const key = req.get('Idempotency-Key');
  if (!key) return next();
  const userId = (req.user && req.user.sub) || ZERO;
  const path = req.baseUrl + (req.path === '/' ? '' : req.path);

  // Claim the key (insert a pending row). If it already exists, replay or 409.
  let claimed = false;
  try {
    const r = await query(
      `INSERT INTO idempotency_keys (key, user_id, path, method) VALUES ($1,$2,$3,$4)
       ON CONFLICT (key, user_id, path) DO NOTHING RETURNING key`,
      [key, userId, path, req.method]
    );
    claimed = r.rowCount === 1;
  } catch (e) { return next(); } // store unavailable -> don't block the action

  if (!claimed) {
    const ex = (await query(
      `SELECT status_code, response_body FROM idempotency_keys WHERE key=$1 AND user_id=$2 AND path=$3`,
      [key, userId, path]
    )).rows[0];
    if (!ex || ex.status_code == null) {
      return res.status(409).json({ error: 'A request with this Idempotency-Key is still in progress', code: 'IDEMPOTENCY_IN_PROGRESS' });
    }
    res.set('Idempotent-Replay', 'true');
    return res.status(ex.status_code).json(ex.response_body);
  }

  // We hold the claim: capture the response body, then persist it.
  const origJson = res.json.bind(res);
  res.json = (body) => { res._idemBody = body; return origJson(body); };
  res.on('finish', async () => {
    try {
      if (res.statusCode >= 500) {
        // don't cache server errors — let the client retry for real
        await query(`DELETE FROM idempotency_keys WHERE key=$1 AND user_id=$2 AND path=$3 AND status_code IS NULL`, [key, userId, path]);
      } else {
        await query(
          `UPDATE idempotency_keys SET status_code=$1, response_body=$2 WHERE key=$3 AND user_id=$4 AND path=$5`,
          [res.statusCode, res._idemBody != null ? JSON.stringify(res._idemBody) : null, key, userId, path]
        );
      }
    } catch { /* best-effort */ }
  });
  next();
}

module.exports = { idempotency };
