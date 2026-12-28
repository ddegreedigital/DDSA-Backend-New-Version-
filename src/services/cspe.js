// CSPE — Cross-Sector Processing Engine. The orchestrator that sits above the
// processing models. Whatever model a programme runs (PRPM piece-rate, EBPM
// batch), a *verified activation* is funnelled through here into ONE commission
// ledger and ONE settlement pipeline. This is what lets many sectors share the
// same money spine.
//
//   EBPM: an approved farmer       -> cspe.activate({ sourceType: 'farmer', ... })
//   PRPM: a verified task          -> cspe.activate({ sourceType: 'task',   ... })

const commission = require('./commission');
const settlement = require('./settlement');
const mat = require('./mat');
const { ApiError } = require('../middleware/error');

async function loadProgramme(client, programmeId) {
  const { rows } = await client.query(
    `SELECT * FROM programmes WHERE programme_id = $1`,
    [programmeId]
  );
  if (!rows[0]) throw new ApiError(400, `Unknown programme ${programmeId}`);
  return rows[0];
}

// Turn a verified unit of work (from any model) into a ledger entry + an open
// settlement journal. Returns { programme, ledger, journal }.
async function activate(client, { programmeId, agentId, sourceType, sourceId, farmerId }) {
  const programme = await loadProgramme(client, programmeId);
  // The gross is the programme's rate per unit (PROG_ECON), falling back to the
  // flat unit_amount when no rate is set.
  const gross = Number(programme.rate != null ? programme.rate : programme.unit_amount);
  const split = commission.computeSplit(programme, gross);

  const { rows: ledgerRows } = await client.query(
    `INSERT INTO commission_ledger
       (agent_id, source_type, source_id, farmer_id, programme_id, gross_amount,
        agent_share, ambassador_share, super_agent_share, ddsa_share, gam_pool_share)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [agentId, sourceType, sourceId, farmerId || null, programmeId, split.gross,
     split.agent, split.ambassador, split.superAgent, split.ddsa, split.gamPool]
  );
  const ledger = ledgerRows[0];

  const journal = await settlement.open(client, {
    agentId, programmeId, sourceType, sourceId, farmerId: farmerId || null, ledgerId: ledger.id,
  });

  // Count the activation toward the agent's MAT cycle.
  const matCycle = await mat.recordJob(client, agentId, programme.mat);

  return { programme, ledger, journal, mat: matCycle };
}

module.exports = { loadProgramme, activate };
