// Onboarding & KYC submission.
//   recruiters (ambassador / super_agent / ops) -> apply, attach documents
//   team_lead -> verify (KYC completeness gate)
//   group_lead / ops -> approve (creates the account) or reject
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');
const onboarding = require('../services/onboarding');

const router = express.Router();
router.use(authenticate);

const RECRUITER = ['ambassador', 'super_agent', roles.OPS_ADMIN];
const REVIEWER_QUEUE = [roles.TEAM_LEAD, roles.GROUP_LEAD, roles.OPS_ADMIN];

// POST /onboarding/apply
router.post('/apply', requireRole(...RECRUITER), asyncHandler(async (req, res) => {
  const app = await withTransaction((c) => onboarding.apply(c, req.body || {}, req.user.sub));
  await audit(req, 'onboarding.apply', 'onboarding', app.id, { role: app.role, tier: app.kyc_tier });
  res.status(201).json(app);
}));

// GET /onboarding  (review queue)
router.get('/', requireRole(...REVIEWER_QUEUE), asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { limit, offset } = parsePage(req.query);
  const params = status ? [status] : [];
  const where = status ? 'WHERE status=$1' : '';
  const total = Number((await query(`SELECT COUNT(*)::int n FROM onboarding_applications ${where}`, params)).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  const rows = (await query(
    `SELECT * FROM onboarding_applications ${where} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    params
  )).rows;
  res.json(rows.map(onboarding.maskApp));
}));

// GET /onboarding/:id  (with documents + outstanding KYC)
router.get('/:id', requireRole(...REVIEWER_QUEUE, ...RECRUITER), asyncHandler(async (req, res) => {
  const app = (await query(`SELECT * FROM onboarding_applications WHERE id=$1`, [req.params.id])).rows[0];
  if (!app) throw new ApiError(404, 'Application not found');
  const docs = (await query(`SELECT document, reference FROM onboarding_documents WHERE application_id=$1`, [req.params.id])).rows;
  const missing = await withTransaction((c) => onboarding.missingDocs(c, req.params.id));
  res.json({ ...onboarding.maskApp(app), documents: docs, missing_documents: missing });
}));

// POST /onboarding/:id/documents
router.post('/:id/documents', requireRole(...RECRUITER), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.document) throw new ApiError(400, 'document required');
  const d = await withTransaction((c) => onboarding.addDocument(c, req.params.id, b.document, b.reference));
  res.status(201).json(d);
}));

// POST /onboarding/:id/verify  (team lead)
router.post('/:id/verify', requireRole(roles.TEAM_LEAD), asyncHandler(async (req, res) => {
  const app = await withTransaction((c) => onboarding.verify(c, req.params.id, req.user.sub));
  await audit(req, 'onboarding.verify', 'onboarding', req.params.id, {});
  res.json(app);
}));

// POST /onboarding/:id/approve  (group lead or ops) -> creates the account
router.post('/:id/approve', requireRole(roles.GROUP_LEAD, roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const out = await withTransaction((c) => onboarding.approve(c, req.params.id, req.user.sub));
  await audit(req, 'onboarding.approve', 'onboarding', req.params.id, { user_id: out.user.id });
  res.json(out);
}));

// POST /onboarding/:id/reject
router.post('/:id/reject', requireRole(roles.GROUP_LEAD, roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const app = await withTransaction((c) => onboarding.reject(c, req.params.id, req.user.sub));
  await audit(req, 'onboarding.reject', 'onboarding', req.params.id, {});
  res.json(app);
}));

module.exports = router;
