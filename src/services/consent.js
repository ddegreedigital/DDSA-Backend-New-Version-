// Consent ledger (NDPA lawful basis). Append-only: record() writes an immutable
// GRANTED/WITHDRAWN row; currentState() derives the live status per purpose from
// the latest row; history() returns the full trail.
const { ApiError } = require('../middleware/error');

const SUBJECTS = ['user', 'farmer'];
const BASES = ['consent', 'contract', 'legal_obligation', 'vital_interest', 'public_interest', 'legitimate_interest'];

async function record(client, { subjectType, subjectId, purpose, action, lawfulBasis, sharedWith, retention, noticeVersion, actorId, note }) {
  if (!SUBJECTS.includes(subjectType)) throw new ApiError(400, `subject_type must be one of ${SUBJECTS.join(', ')}`);
  if (!subjectId) throw new ApiError(400, 'subject_id required');
  if (!purpose) throw new ApiError(400, 'purpose required');
  if (!['GRANTED', 'WITHDRAWN'].includes(action)) throw new ApiError(400, 'action must be GRANTED or WITHDRAWN');
  const basis = lawfulBasis || 'consent';
  if (!BASES.includes(basis)) throw new ApiError(400, `lawful_basis must be one of ${BASES.join(', ')}`);
  const row = (await client.query(
    `INSERT INTO consent_events (subject_type, subject_id, purpose, lawful_basis, shared_with, retention, notice_version, action, actor_id, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [subjectType, subjectId, purpose, basis, sharedWith || null, retention || null, noticeVersion || null, action, actorId || null, note || null]
  )).rows[0];
  return row;
}

// Live status per purpose: the latest event for each purpose.
async function currentState(client, subjectType, subjectId) {
  const rows = (await client.query(
    `SELECT DISTINCT ON (purpose) purpose, action, lawful_basis, shared_with, retention, notice_version, created_at
     FROM consent_events WHERE subject_type=$1 AND subject_id=$2
     ORDER BY purpose, created_at DESC`, [subjectType, subjectId]
  )).rows;
  return rows.map((r) => ({
    purpose: r.purpose, status: r.action === 'GRANTED' ? 'active' : 'withdrawn',
    lawful_basis: r.lawful_basis, shared_with: r.shared_with, retention: r.retention,
    notice_version: r.notice_version, since: r.created_at,
  }));
}

async function history(client, subjectType, subjectId) {
  return (await client.query(
    `SELECT purpose, action, lawful_basis, shared_with, retention, notice_version, note, created_at
     FROM consent_events WHERE subject_type=$1 AND subject_id=$2 ORDER BY created_at`,
    [subjectType, subjectId]
  )).rows;
}

// True if the subject currently has active consent for a purpose.
async function hasActiveConsent(client, subjectType, subjectId, purpose) {
  const r = (await client.query(
    `SELECT action FROM consent_events WHERE subject_type=$1 AND subject_id=$2 AND purpose=$3
     ORDER BY created_at DESC LIMIT 1`, [subjectType, subjectId, purpose]
  )).rows[0];
  return !!r && r.action === 'GRANTED';
}

module.exports = { record, currentState, history, hasActiveConsent, SUBJECTS, BASES };
