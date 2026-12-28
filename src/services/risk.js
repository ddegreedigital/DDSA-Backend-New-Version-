// Risk evaluation. Runs the active fraud rules against an amount and raises a
// flag per hit. A 'block' hit means settlement must hold for review; a 'review'
// hit is recorded but does not stop the money. Called at execute.

async function evaluate(client, { amount, subjectType, subjectId }) {
  const rules = (await client.query(
    `SELECT * FROM fraud_rules WHERE active = true AND kind = 'amount_over'`
  )).rows;
  const flags = [];
  let blocked = false;
  for (const r of rules) {
    if (Number(amount) > Number(r.threshold)) {
      const flag = (await client.query(
        `INSERT INTO fraud_flags (rule_id, subject_type, subject_id, severity, detail)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [r.id, subjectType || null, subjectId ? String(subjectId) : null, r.severity,
         `amount ${amount} over ${r.threshold} (${r.name})`]
      )).rows[0];
      flags.push(flag);
      if (r.severity === 'block') blocked = true;
    }
  }
  return { blocked, flags };
}

module.exports = { evaluate };
