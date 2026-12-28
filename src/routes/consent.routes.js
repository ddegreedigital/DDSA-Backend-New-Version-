// Consent ledger API. DPO (ops) records and reviews consent for any subject;
// a signed-in user can read their own consent state.
const express = require('express');
const { withTransaction, query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const consent = require('../services/consent');

const router = express.Router();
router.use(authenticate);

// A user's own consent state (subject_type=user, subject_id=self)
router.get('/me', asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => consent.currentState(c, 'user', req.user.sub)));
}));

// Everything below is DPO/ops only
router.use(requireRole(roles.OPS_ADMIN));

router.post('/grant', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const row = await withTransaction((c) => consent.record(c, {
    subjectType: b.subject_type, subjectId: b.subject_id, purpose: b.purpose, action: 'GRANTED',
    lawfulBasis: b.lawful_basis, sharedWith: b.shared_with, retention: b.retention,
    noticeVersion: b.notice_version, actorId: req.user.sub, note: b.note,
  }));
  await audit(req, 'consent.grant', b.subject_type, b.subject_id, { purpose: b.purpose });
  res.status(201).json(row);
}));

router.post('/withdraw', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const row = await withTransaction((c) => consent.record(c, {
    subjectType: b.subject_type, subjectId: b.subject_id, purpose: b.purpose, action: 'WITHDRAWN',
    lawfulBasis: b.lawful_basis, actorId: req.user.sub, note: b.note,
  }));
  await audit(req, 'consent.withdraw', b.subject_type, b.subject_id, { purpose: b.purpose });
  res.status(201).json(row);
}));

router.get('/:subjectType/:subjectId', asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => consent.currentState(c, req.params.subjectType, req.params.subjectId)));
}));

router.get('/:subjectType/:subjectId/history', asyncHandler(async (req, res) => {
  res.json(await withTransaction((c) => consent.history(c, req.params.subjectType, req.params.subjectId)));
}));

module.exports = router;
