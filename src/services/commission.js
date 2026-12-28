// Commission split maths. The split is config on the programme, not code, so a
// programme can override the default. Default (CEO-confirmed):
//   Agent 50% / Ambassador 15% / Super-Agent 10% / DDSA 15% / Operations (GAM) pool 10%
// On an NGN 450 unit: 225 / 67.50 / 45 / 67.50 / 45.
// Used by every processing model through the CSPE orchestrator (src/services/cspe.js).

const { ApiError } = require('../middleware/error');

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// Returns the five shares; the agent share absorbs any rounding remainder so
// the parts always sum to gross.
function computeSplit(programme, gross) {
  const g = Number(gross);
  const ambassador = round2(g * Number(programme.split_ambassador));
  const superAgent = round2(g * Number(programme.split_super_agent));
  const ddsa = round2(g * Number(programme.split_ddsa));
  const gamPool = round2(g * Number(programme.split_gam_pool));
  const agent = round2(g - ambassador - superAgent - ddsa - gamPool);
  const total = round2(agent + ambassador + superAgent + ddsa + gamPool);
  if (total !== round2(g)) {
    throw new ApiError(500, 'Commission split does not reconcile to gross');
  }
  return { agent, ambassador, superAgent, ddsa, gamPool, gross: round2(g) };
}

module.exports = { computeSplit, round2 };
