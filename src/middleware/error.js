// Small error helpers.

class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || undefined;
  }
}

// Wrap an async route so thrown errors reach the error handler.
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || 500;
  if (status >= 500) {
    // eslint-disable-next-line no-console
    console.error(err);
  }
  res.status(status).json({
    error: err.message || 'Internal error',
    code: err.code || undefined,
    request_id: req.id || undefined, // correlate the error with the access log
  });
}

module.exports = { ApiError, asyncHandler, errorHandler };
