// Brute-force protection for login. In-memory, dependency-free: counts
// CONSECUTIVE FAILED attempts per identifier within a window and blocks once a
// threshold is passed; a successful login clears the counter. Keyed by the
// login identifier (+ IP) so a legitimate user signing in is never throttled by
// others' failures. For a multi-instance deployment back this with Redis.
const WINDOW_MS = Number(process.env.AUTH_WINDOW_MS) || 15 * 60 * 1000;
const MAX_FAILS = Number(process.env.AUTH_MAX_FAILURES) || 10;

const buckets = new Map(); // key -> { fails, firstTs }

function keyFor(req) {
  const login = String((req.body && req.body.login) || '').toLowerCase().trim();
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  return `${login}|${ip}`;
}

function sweep(now) {
  for (const [k, b] of buckets) if (now - b.firstTs > WINDOW_MS) buckets.delete(k);
}

// Pre-handler gate + records the outcome once the response is sent.
function loginThrottle(req, res, next) {
  const now = Date.now();
  if (buckets.size > 5000) sweep(now); // bound memory
  const key = keyFor(req);
  const b = buckets.get(key);
  if (b && now - b.firstTs <= WINDOW_MS && b.fails >= MAX_FAILS) {
    const retry = Math.ceil((WINDOW_MS - (now - b.firstTs)) / 1000);
    res.set('Retry-After', String(retry));
    return res.status(429).json({ error: 'Too many failed login attempts. Try again later.', code: 'RATE_LIMITED', retry_after_seconds: retry });
  }
  res.on('finish', () => {
    const t = Date.now();
    if (res.statusCode === 200) { buckets.delete(key); return; }          // success clears
    if (res.statusCode === 401) {                                         // bad credentials count
      const cur = buckets.get(key);
      if (!cur || t - cur.firstTs > WINDOW_MS) buckets.set(key, { fails: 1, firstTs: t });
      else cur.fails += 1;
    }
  });
  next();
}

module.exports = { loginThrottle, MAX_FAILS, WINDOW_MS };
