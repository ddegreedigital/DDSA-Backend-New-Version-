// Network tree: onboard Super-Agents and Ambassadors, link agents, and let an
// upline see its downline and override earnings.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate);

async function createUser({ login, full_name, role, upline_id, password }) {
  const hash = await bcrypt.hash(password || 'passwordpassword', 10);
  const { rows } = await query(
    `INSERT INTO users (login, full_name, role, upline_id, password_hash)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, login, full_name, role, upline_id`,
    [login, full_name, role, upline_id || null, hash]
  );
  await query(`INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [rows[0].id]);
  return rows[0];
}

// POST /network/super-agent  (ops_admin)
router.post('/super-agent', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.login || !b.full_name) throw new ApiError(400, 'login and full_name required');
  const u = await createUser({ ...b, role: 'super_agent' });
  await audit(req, 'network.super_agent.create', 'user', u.id);
  res.status(201).json(u);
}));

// POST /network/ambassador  (ops_admin)  { login, full_name, super_agent_id }
router.post('/ambassador', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.login || !b.full_name) throw new ApiError(400, 'login and full_name required');
  const u = await createUser({ ...b, role: 'ambassador', upline_id: b.super_agent_id });
  await audit(req, 'network.ambassador.create', 'user', u.id);
  res.status(201).json(u);
}));

// POST /network/agent-link  (ops_admin)  { agent_id, ambassador_id }
router.post('/agent-link', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.agent_id || !b.ambassador_id) throw new ApiError(400, 'agent_id and ambassador_id required');
  const { rows } = await query(
    `UPDATE users SET upline_id=$2 WHERE id=$1 AND role='agent' RETURNING id, upline_id`,
    [b.agent_id, b.ambassador_id]
  );
  if (!rows[0]) throw new ApiError(404, 'agent not found');
  await audit(req, 'network.agent.link', 'user', b.agent_id);
  res.json(rows[0]);
}));

// GET /network/wallet  (ambassador | super_agent)  -> own wallet + override records
router.get('/wallet', requireRole('ambassador', 'super_agent'), asyncHandler(async (req, res) => {
  const wallet = (await query(`SELECT * FROM wallets WHERE user_id=$1`, [req.user.sub])).rows[0]
    || { balance_accrued: 0, balance_available: 0 };
  const overrides = (await query(
    `SELECT role, amount, from_agent_id, created_at FROM overrides
     WHERE beneficiary_id=$1 ORDER BY created_at DESC`, [req.user.sub]
  )).rows;
  res.json({ wallet, overrides });
}));

// GET /network/downline  (ambassador | super_agent)  -> direct downline
router.get('/downline', requireRole('ambassador', 'super_agent'), asyncHandler(async (req, res) => {
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(`SELECT COUNT(*)::int n FROM users WHERE upline_id=$1`, [req.user.sub])).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  const { rows } = await query(
    `SELECT id, login, full_name, role FROM users WHERE upline_id=$1 ORDER BY login LIMIT ${limit} OFFSET ${offset}`,
    [req.user.sub]
  );
  res.json(rows);
}));

module.exports = router;
