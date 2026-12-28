// Audit-trail query API (DPO / ops only). The platform writes an audit row for
// every state-changing action; this lets a compliance officer review it — the
// accountability evidence a DPCO must be able to produce. Read-only.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));

// GET /audit?action=&action_prefix=&entity=&entity_id=&actor_id=&since=&until=&limit=&offset=
router.get('/', asyncHandler(async (req, res) => {
  const q = req.query;
  const where = [];
  const params = [];
  const add = (cond, val) => { params.push(val); where.push(cond.replace('$?', '$' + params.length)); };
  if (q.action) add('al.action = $?', q.action);
  if (q.action_prefix) add('al.action LIKE $?', String(q.action_prefix) + '%');
  if (q.entity) add('al.entity = $?', q.entity);
  if (q.entity_id) add('al.entity_id = $?', q.entity_id);
  if (q.actor_id) add('al.actor_id = $?', q.actor_id);
  if (q.since) add('al.created_at >= $?', q.since);
  if (q.until) add('al.created_at <= $?', q.until);

  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), 500);
  const offset = Math.max(parseInt(q.offset, 10) || 0, 0);
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = Number((await query(`SELECT COUNT(*)::int n FROM audit_log al ${whereSql}`, params)).rows[0].n);
  const rows = (await query(
    `SELECT al.id, al.action, al.entity, al.entity_id, al.detail, al.ip, al.created_at,
            al.actor_id, u.login AS actor_login, u.role AS actor_role
     FROM audit_log al LEFT JOIN users u ON u.id = al.actor_id
     ${whereSql} ORDER BY al.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params
  )).rows;
  res.json({ total, limit, offset, count: rows.length, entries: rows });
}));

// GET /audit/actions — distinct actions with counts (to build filters / a compliance summary)
router.get('/actions', asyncHandler(async (req, res) => {
  res.json((await query(
    `SELECT action, COUNT(*)::int n, MAX(created_at) AS last_at FROM audit_log GROUP BY action ORDER BY action`
  )).rows);
}));

// GET /audit/entity/:entity/:id — the full trail for one record (e.g. a payout batch, a user)
router.get('/entity/:entity/:id', asyncHandler(async (req, res) => {
  if (!req.params.entity || !req.params.id) throw new ApiError(400, 'entity and id required');
  res.json((await query(
    `SELECT al.id, al.action, al.detail, al.created_at, u.login AS actor_login
     FROM audit_log al LEFT JOIN users u ON u.id=al.actor_id
     WHERE al.entity=$1 AND al.entity_id=$2 ORDER BY al.id`,
    [req.params.entity, req.params.id]
  )).rows);
}));

module.exports = router;
