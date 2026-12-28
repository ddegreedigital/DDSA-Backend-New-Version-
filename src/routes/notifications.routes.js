// Notifications: every user reads and clears their own. No cross-user access.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query } = require('../db');
const { authenticate } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');

const router = express.Router();
router.use(authenticate);

// GET /notifications?unread=true
router.get('/', asyncHandler(async (req, res) => {
  const unreadOnly = req.query.unread === 'true';
  const { limit, offset } = parsePage(req.query);
  const filter = unreadOnly ? 'AND read=false' : '';
  const total = Number((await query(`SELECT COUNT(*)::int n FROM notifications WHERE user_id=$1 ${filter}`, [req.user.sub])).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  res.json((await query(
    `SELECT id, type, title, body, data, read, created_at FROM notifications
     WHERE user_id=$1 ${filter} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    [req.user.sub]
  )).rows);
}));

// GET /notifications/unread-count
router.get('/unread-count', asyncHandler(async (req, res) => {
  const r = (await query(`SELECT COUNT(*) AS n FROM notifications WHERE user_id=$1 AND read=false`, [req.user.sub])).rows[0];
  res.json({ unread: Number(r.n) });
}));

// POST /notifications/:id/read  (only your own)
router.post('/:id/read', asyncHandler(async (req, res) => {
  const r = await query(`UPDATE notifications SET read=true WHERE id=$1 AND user_id=$2 RETURNING id`, [req.params.id, req.user.sub]);
  res.json({ updated: r.rowCount });
}));

// POST /notifications/read-all
router.post('/read-all', asyncHandler(async (req, res) => {
  const r = await query(`UPDATE notifications SET read=true WHERE user_id=$1 AND read=false`, [req.user.sub]);
  res.json({ updated: r.rowCount });
}));

module.exports = router;
