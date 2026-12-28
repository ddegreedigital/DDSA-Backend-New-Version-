const jwt = require('jsonwebtoken');
const config = require('../config');
const { ApiError } = require('./error');

// Issue a token carrying the claims every access check reads.
function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      login: user.login,
      role: user.role,
      territory: user.territory || null,
      programme_id: user.programme_id || null,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

// Verify the bearer token and attach req.user.
function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new ApiError(401, 'Missing bearer token'));
  try {
    req.user = jwt.verify(token, config.jwtSecret);
    return next();
  } catch (e) {
    return next(new ApiError(401, 'Invalid or expired token'));
  }
}

// Allow only the listed roles. Access is decided here, server-side — the
// frontend menu is a convenience, never the control.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new ApiError(401, 'Not authenticated'));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, 'Forbidden for this role'));
    }
    return next();
  };
}

module.exports = { signToken, authenticate, requireRole };
