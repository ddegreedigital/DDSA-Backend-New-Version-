// Event log / notifications. emit() writes one notification on the same client
// (transaction) as the triggering event, so it commits or rolls back with it —
// a notification is never a lie about something that did not happen.
async function emit(client, { userId, role, type, title, body, data }) {
  await client.query(
    `INSERT INTO notifications (user_id, role_scope, type, title, body, data)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [userId || null, role || null, type, title, body || null, data ? JSON.stringify(data) : null]
  );
}

// Fan a broadcast out to every user holding a role (one row each, so each
// recipient can mark their own as read).
async function emitToRole(client, role, payload) {
  const users = (await client.query(`SELECT id FROM users WHERE role=$1`, [role])).rows;
  for (const u of users) await emit(client, { ...payload, userId: u.id, role });
}

module.exports = { emit, emitToRole };
