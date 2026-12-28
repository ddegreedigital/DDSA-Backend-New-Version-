// NDPA data-subject rights — DPO (ops) only. Every access and erasure is
// audit-logged, since a DSAR export and an erasure are themselves processing
// events a DPCO must be able to evidence.
const express = require('express');
const { withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const privacy = require('../services/privacy');

const router = express.Router();
router.use(authenticate, requireRole(roles.OPS_ADMIN));

// GET /privacy/subjects/:userId/export  -> full DSAR package
router.get('/subjects/:userId/export', asyncHandler(async (req, res) => {
  const pkg = await withTransaction((c) => privacy.exportSubject(c, req.params.userId));
  await audit(req, 'privacy.export', 'user', req.params.userId, {});
  res.json(pkg);
}));

// POST /privacy/subjects/:userId/erase { reason }  -> right to erasure (anonymise)
router.post('/subjects/:userId/erase', asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => privacy.erase(c, req.params.userId, (req.body || {}).reason));
  await audit(req, 'privacy.erase', 'user', req.params.userId, { reason: (req.body || {}).reason || null });
  res.json(out);
}));

module.exports = router;
