// MAT cycle (Minimum Assigned Target). One row per agent per month; each
// activation counts a job toward the cycle's target. KPI boost is any job
// beyond the target. Mirrors the Agent Hub's MAT_CYCLE.

function cycleKey(d = new Date()) {
  return d.toISOString().slice(0, 7); // 'YYYY-MM'
}

// Count one completed job for the agent in the current cycle.
async function recordJob(client, agentId, target) {
  const cycle = cycleKey();
  const { rows } = await client.query(
    `INSERT INTO mat_cycles (agent_id, cycle, jobs, target)
     VALUES ($1,$2,1,$3)
     ON CONFLICT (agent_id, cycle)
       DO UPDATE SET jobs = mat_cycles.jobs + 1, updated_at = now()
     RETURNING *`,
    [agentId, cycle, target || 0]
  );
  const r = rows[0];
  const met = r.target > 0 && r.jobs >= r.target;
  if (met !== r.met) {
    await client.query(`UPDATE mat_cycles SET met = $2 WHERE id = $1`, [r.id, met]);
    r.met = met;
  }
  return r;
}

async function current(client, agentId) {
  const cycle = cycleKey();
  const { rows } = await client.query(
    `SELECT * FROM mat_cycles WHERE agent_id = $1 AND cycle = $2`,
    [agentId, cycle]
  );
  const r = rows[0] || { agent_id: agentId, cycle, jobs: 0, target: 0, met: false };
  return {
    cycle: r.cycle,
    jobs: r.jobs,
    target: r.target,
    met: r.met,
    kpi_boost: Math.max(0, r.jobs - r.target), // jobs beyond MAT
  };
}

module.exports = { cycleKey, recordJob, current };
