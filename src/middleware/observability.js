// Observability: a correlation id per request and a one-line access log.
// The request id is taken from an inbound X-Request-Id (so a trace can span the
// frontend and backend) or generated, echoed in the response header, and made
// available as req.id for the logger and error handler.
const crypto = require('crypto');

function requestId(req, res, next) {
  const incoming = req.get('X-Request-Id');
  req.id = (incoming && incoming.slice(0, 64)) || crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  next();
}

// Structured one-line log per request. Silent under tests, and skips health
// probes to avoid noise. Writes JSON so it is easy to ship to a log aggregator.
function requestLogger(req, res, next) {
  if (process.env.LOG_SILENT === '1' || process.env.NODE_ENV === 'test') return next();
  if (req.path === '/health' || req.path === '/ready') return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const line = {
      t: new Date().toISOString(), id: req.id, method: req.method, path: req.originalUrl.split('?')[0],
      status: res.statusCode, ms: Math.round(ms), user: (req.user && req.user.sub) || null,
    };
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(line));
  });
  next();
}

module.exports = { requestId, requestLogger };
