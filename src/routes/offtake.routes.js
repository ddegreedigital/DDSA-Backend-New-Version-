// Offtaker routes (offtaker). Own programme only. Scaffold: empty until a
// programme switches offtake on.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate, requireRole(roles.OFFTAKER));

// GET /offtake  -> lots available in the offtaker's programme (none until enabled)
router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT l.id, l.crop, l.quantity_kg, l.status
     FROM lots l JOIN cooperatives c ON c.id = l.cooperative_id
     WHERE l.status = 'open'
     ORDER BY l.created_at DESC`
  );
  res.json({ programme_id: req.user.programme_id, lots: rows });
}));

module.exports = router;
