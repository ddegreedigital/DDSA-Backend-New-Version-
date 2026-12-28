// Backward-compatible list pagination. Handlers still return a plain array; the
// page metadata travels in response headers (X-Total-Count, X-Limit, X-Offset),
// so existing clients are unaffected while large tables stay bounded.
function parsePage(q, { defaultLimit = 50, maxLimit = 200 } = {}) {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || defaultLimit, 1), maxLimit);
  const offset = Math.max(parseInt(q.offset, 10) || 0, 0);
  return { limit, offset };
}

function setPageHeaders(res, { total, limit, offset }) {
  res.set('X-Total-Count', String(total));
  res.set('X-Limit', String(limit));
  res.set('X-Offset', String(offset));
}

module.exports = { parsePage, setPageHeaders };
