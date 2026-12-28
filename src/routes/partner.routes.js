// Sponsor Bank routes (sponsor_bank). Own programme only; model-agnostic.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate, requireRole(roles.SPONSOR));

// GET /partner/collection  -> settled activations in the sponsor's own programme
router.get('/collection', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT sj.id AS journal_id, sj.source_type,
            COALESCE(f.full_name, t.title) AS label,
            CASE WHEN f.bvn IS NULL THEN NULL ELSE '****' || right(f.bvn, 4) END AS bvn_masked,
            sj.stage, sj.settlement_ref, sj.collection_ref
     FROM settlement_journal sj
     LEFT JOIN farmers f ON f.id = sj.source_id AND sj.source_type = 'farmer'
     LEFT JOIN tasks t   ON t.id = sj.source_id AND sj.source_type = 'task'
     WHERE sj.programme_id = $1 AND sj.stage = 'WALLET'
     ORDER BY sj.updated_at DESC`,
    [req.user.programme_id]
  );
  res.json(rows);
}));

module.exports = router;
