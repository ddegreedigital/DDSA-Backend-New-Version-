// KYC tiers and the document x tier matrix (KYC_TIER_MATRIX). Reference data.
const express = require('express');
const { query } = require('../db');
const { authenticate } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');

const router = express.Router();
router.use(authenticate);

// GET /kyc/matrix  -> tiers (ranked) + which documents each tier requires
router.get('/matrix', asyncHandler(async (req, res) => {
  const tiers = (await query(`SELECT code, name, rank FROM kyc_tiers ORDER BY rank`)).rows;
  const reqs = (await query(`SELECT document, tier, required FROM kyc_requirements`)).rows;
  const byDoc = {};
  for (const r of reqs) {
    byDoc[r.document] = byDoc[r.document] || { document: r.document, tiers: {} };
    byDoc[r.document].tiers[r.tier] = r.required;
  }
  res.json({ tiers, documents: Object.values(byDoc) });
}));

module.exports = router;
