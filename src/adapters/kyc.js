// KYC adapter — NIN via NIMC, BVN via NIBSS. STUBBED (validate-only).
// Before real disbursement, replace with the real validations. For now it does
// a format check and returns "pending" so the workflow can run end to end.

function looksLikeNin(nin) {
  return typeof nin === 'string' && /^\d{11}$/.test(nin);
}
function looksLikeBvn(bvn) {
  return typeof bvn === 'string' && /^\d{11}$/.test(bvn);
}

module.exports = {
  async validateNin(nin) {
    return { field: 'nin', valid: looksLikeNin(nin), status: 'simulated' };
  },
  async validateBvn(bvn) {
    return { field: 'bvn', valid: looksLikeBvn(bvn), status: 'simulated' };
  },
};
