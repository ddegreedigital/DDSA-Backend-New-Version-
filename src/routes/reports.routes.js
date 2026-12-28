// Statements & reporting (read-only). Any earner sees their own statement;
// ops see any earner's statement, programme summaries and the platform roll-up.
const express = require('express');
const { withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const roles = require('../lib/roles');
const reports = require('../services/reports');

const router = express.Router();
router.use(authenticate);

// GET /reports/statement/me  — the caller's own statement
router.get('/statement/me', asyncHandler(async (req, res) => {
  const s = await withTransaction((c) => reports.earnerStatement(c, req.user.sub));
  if (!s) throw new ApiError(404, 'No statement');
  res.json(s);
}));

// GET /reports/statement/:userId  — ops only
router.get('/statement/:userId', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const s = await withTransaction((c) => reports.earnerStatement(c, req.params.userId));
  if (!s) throw new ApiError(404, 'Earner not found');
  res.json(s);
}));

// GET /reports/programme/:programmeId  — ops only
router.get('/programme/:programmeId', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const s = await withTransaction((c) => reports.programmeSummary(c, req.params.programmeId));
  if (!s) throw new ApiError(404, 'Programme not found');
  res.json(s);
}));

// GET /reports/summary  — platform roll-up, ops only
router.get('/summary', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => reports.platformSummary(c)));
}));

module.exports = router;
