// Programme configuration helpers: validate the commission split and preview
// the naira breakdown. The split MUST sum to 1.0 — an invalid split would leak
// or lose money across every settlement, so it is rejected at write time.
const { ApiError } = require('../middleware/error');

const SPLIT_KEYS = ['split_agent', 'split_ambassador', 'split_super_agent', 'split_ddsa', 'split_gam_pool'];
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const round4 = (n) => Math.round(Number(n) * 10000) / 10000;

// Merge provided split fields over an existing set (for PATCH), returning the
// full five-way split. Values must each be a fraction in [0,1].
function mergeSplit(existing, patch) {
  const out = {};
  for (const k of SPLIT_KEYS) {
    const v = patch[k] != null ? Number(patch[k]) : (existing ? Number(existing[k]) : undefined);
    if (v == null || Number.isNaN(v)) throw new ApiError(400, `${k} is required`);
    if (v < 0 || v > 1) throw new ApiError(400, `${k} must be a fraction between 0 and 1`);
    out[k] = round4(v);
  }
  return out;
}

// Throws unless the five shares sum to 1.0 (within rounding tolerance).
function validateSplit(split) {
  const sum = round4(SPLIT_KEYS.reduce((s, k) => s + Number(split[k]), 0));
  if (Math.abs(sum - 1) > 0.0001) {
    throw new ApiError(400, `Commission split must sum to 1.0 (got ${sum})`, 'BAD_SPLIT');
  }
  return split;
}

// Naira breakdown of a unit amount against a split.
function previewSplit(unitAmount, split) {
  const unit = Number(unitAmount);
  const parts = {};
  for (const k of SPLIT_KEYS) parts[k.replace('split_', '')] = round2(unit * Number(split[k]));
  const total = round2(Object.values(parts).reduce((s, v) => s + v, 0));
  return { unit_amount: unit, breakdown: parts, total };
}

module.exports = { SPLIT_KEYS, mergeSplit, validateSplit, previewSplit };
