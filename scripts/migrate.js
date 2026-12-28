// Apply the schema. Usage: npm run migrate
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  try {
    await pool.query(sql);
    console.log('schema applied');
  } catch (e) {
    console.error('migrate failed:', e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
