const { query } = require('../db');

// Append-only audit. Best-effort: a logging failure never blocks the action,
// but every state change and data access should call this.
async function audit(req, action, entity, entityId, detail) {
  try {
    await query(
      `INSERT INTO audit_log (actor_id, action, entity, entity_id, detail, ip)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        req.user ? req.user.sub : null,
        action,
        entity || null,
        entityId ? String(entityId) : null,
        detail ? JSON.stringify(detail) : null,
        req.ip || null,
      ]
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('audit write failed:', e.message);
  }
}

module.exports = { audit };
