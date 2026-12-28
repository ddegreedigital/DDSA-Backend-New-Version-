const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { signToken, authenticate } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');

const router = express.Router();

// POST /auth/login  { login, password }  (brute-force throttled)
const { loginThrottle } = require('../middleware/rateLimit');
router.post('/login', loginThrottle, asyncHandler(async (req, res) => {
  const { login, password } = req.body || {};
  if (!login || !password) throw new ApiError(400, 'login and password required');

  const { rows } = await query(
    `SELECT id, login, full_name, role, territory, programme_id, password_hash, status
     FROM users WHERE login = $1`,
    [login]
  );
  const user = rows[0];
  // Same error whether the login is unknown or the password is wrong.
  if (!user || user.status !== 'active' || !(await bcrypt.compare(password, user.password_hash))) {
    throw new ApiError(401, 'Login failed');
  }

  const token = signToken(user);
  await audit(Object.assign({}, req, { user: { sub: user.id } }), 'login', 'user', user.id);
  res.json({
    token,
    user: {
      id: user.id, login: user.login, full_name: user.full_name,
      role: user.role, territory: user.territory, programme_id: user.programme_id,
    },
  });
}));

// GET /auth/me
router.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
