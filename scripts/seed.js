// Seed the six pilot roles and a demo programme. Usage: npm run seed
// Test password for every seeded login (change before any real pilot):
const TEST_PASSWORD = 'passwordpassword';

require('dotenv').config();
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const USERS = [
  { login: 'agent',           full_name: 'Agent Olaniyi Adebayo', role: 'agent',        territory: 'LGA-001', programme_id: null },
  { login: 'agric.teamlead',  full_name: 'Demo Team Lead',        role: 'team_lead',    territory: 'LGA-001', programme_id: null },
  { login: 'agric.grouplead', full_name: 'Demo Group Lead',       role: 'group_lead',   territory: 'LGA-001', programme_id: null },
  { login: 'ops.admin',       full_name: 'DDSA Operations',       role: 'ops_admin',    territory: null,      programme_id: null },
  { login: 'agric.sponsor',   full_name: 'Sponsor Bank (FCMB)',   role: 'sponsor_bank', territory: null,      programme_id: 'AGRIC-DEMO-001' },
  { login: 'agric.offtaker',  full_name: 'Demo Offtaker',         role: 'offtaker',     territory: null,      programme_id: 'AGRIC-DEMO-001' },
];

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hash = await bcrypt.hash(TEST_PASSWORD, 10);

    // Sector catalog. New sectors are added here (config), not coded.
    await client.query(
      `INSERT INTO sectors (code, name, default_model) VALUES
         ('agriculture','Agriculture','EBPM'),
         ('banking','Banking','PRPM'),
         ('insurance','Insurance','PRPM'),
         ('pension','Pension','PRPM'),
         ('education','Education','PRPM'),
         ('healthcare','Healthcare','PRPM'),
         ('government','Government & Public Services','PRPM'),
         ('telecoms','Telecoms','PRPM'),
         ('payments','Payments & Fintech','PRPM'),
         ('real_estate','Real Estate','PRPM'),
         ('transport','Transport','PRPM'),
         ('commerce','Commerce & Marketplace','PRPM')
       ON CONFLICT (code) DO NOTHING`
    );

    // Demo programmes across sectors and models. field_schema is the sector's
    // capture form, carried as config; the same engine settles them all.
    const bankFields = JSON.stringify({ fields: [
      { key: 'account_type', label: 'Account type', type: 'select', options: ['savings', 'current'] },
      { key: 'bvn', label: 'BVN', type: 'string' },
    ] });
    const insFields = JSON.stringify({ fields: [
      { key: 'product', label: 'Product', type: 'select', options: ['motor', 'health', 'life'] },
      { key: 'premium', label: 'Premium (NGN)', type: 'number' },
    ] });
    await client.query(
      `INSERT INTO programmes
         (programme_id, name, sector, processing_model, field_schema,
          rate, unit_label, mat, tat, kpi_multiplier) VALUES
         ('AGRIC-DEMO-001','FCMB AgroPass (demo)','agriculture','EBPM',NULL,450,'farmer',80,'72h','2x'),
         ('BANK-DEMO-001','Account opening (demo)','banking','PRPM',$1,600,'account',96,'48h','2x'),
         ('INS-DEMO-001','Insurance sales (demo)','insurance','PRPM',$2,800,'policy',60,'72h','2x'),
         ('HEALTH-DEMO-001','Health enrolment (demo)','healthcare','PRPM',NULL,500,'member',90,'48h','1.5x'),
         ('PENSION-DEMO-001','Pension onboarding (demo)','pension','PRPM',NULL,550,'contributor',85,'72h','2x')
       ON CONFLICT (programme_id) DO NOTHING`,
      [bankFields, insFields]
    );

    // Open PRPM tasks across sectors to claim.
    await client.query(
      `INSERT INTO tasks (programme_id, title, tier) VALUES
         ('BANK-DEMO-001','Open a savings account','Basic'),
         ('BANK-DEMO-001','Open a current account','Premium'),
         ('INS-DEMO-001','Sell a motor insurance policy','Basic'),
         ('HEALTH-DEMO-001','Enrol a member on the health plan','Basic'),
         ('PENSION-DEMO-001','Onboard a new pension contributor','Basic')
       ON CONFLICT DO NOTHING`
    );

    for (const u of USERS) {
      const { rows } = await client.query(
        `INSERT INTO users (login, full_name, role, territory, programme_id, password_hash)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (login) DO UPDATE SET password_hash = EXCLUDED.password_hash
         RETURNING id, role`,
        [u.login, u.full_name, u.role, u.territory, u.programme_id, hash]
      );
      await client.query(
        `INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
        [rows[0].id]
      );
    }

    // Agent sub-type + capabilities (AGENT_TYPES: Field agent).
    await client.query(
      `UPDATE users SET agent_type='Field', capabilities=$1 WHERE login='agent'`,
      [JSON.stringify({ canDoCICO: false, taskTypes: ['MAT', 'Digital', 'Hybrid', 'Manual'] })]
    );
    // Agent has a disbursement account on file (FCMB code 214, 10-digit NUBAN).
    await client.query(`UPDATE users SET bank_code='214', nuban='0123456789' WHERE login='agent'`);

    // Network: a super-agent, an ambassador under them, the agent under the ambassador,
    // so override payouts resolve to real wallets.
    const sa = (await client.query(
      `INSERT INTO users (login, full_name, role, password_hash) VALUES ('super1','Demo Super-Agent','super_agent',$1)
       ON CONFLICT (login) DO UPDATE SET role='super_agent' RETURNING id`, [hash]
    )).rows[0];
    const amb = (await client.query(
      `INSERT INTO users (login, full_name, role, upline_id, password_hash) VALUES ('amb1','Demo Ambassador','ambassador',$1,$2)
       ON CONFLICT (login) DO UPDATE SET upline_id=$1 RETURNING id`, [sa.id, hash]
    )).rows[0];
    await client.query(`INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [sa.id]);
    await client.query(`INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [amb.id]);
    await client.query(`UPDATE users SET upline_id=$1 WHERE login='agent'`, [amb.id]);

    // Sector x product catalogue (a representative slice of MMP_SECTOR_CATALOG).
    const haveProducts = (await client.query(`SELECT 1 FROM products LIMIT 1`)).rowCount;
    if (!haveProducts) {
      await client.query(
        `INSERT INTO products (sector, name, tier) VALUES
           ('agriculture','Farmer Enrolment','Basic'),
           ('banking','Savings Account (Tier 1)','Basic'),
           ('banking','Current Account','Premium'),
           ('insurance','Motor - 3rd Party','Basic'),
           ('insurance','Health Insurance','Premium'),
           ('healthcare','Health Plan Enrolment','Basic'),
           ('pension','RSA Account Opening','Basic')`
      );
    }

    // KYC tiers + the document x tier matrix (KYC_TIER_MATRIX).
    await client.query(
      `INSERT INTO kyc_tiers (code, name, rank) VALUES
         ('bronze','Bronze',1),('silver','Silver',2),('gold','Gold',3),('platinum','Platinum',4)
       ON CONFLICT (code) DO NOTHING`
    );
    await client.query(
      `INSERT INTO kyc_requirements (document, tier, required) VALUES
         ('NIN Slip','bronze',true),('NIN Slip','silver',true),('NIN Slip','gold',true),('NIN Slip','platinum',true),
         ('BVN Verification','bronze',true),('BVN Verification','silver',true),('BVN Verification','gold',true),('BVN Verification','platinum',true),
         ('Passport Photograph','bronze',true),('Passport Photograph','silver',true),('Passport Photograph','gold',true),('Passport Photograph','platinum',true),
         ('Utility Bill','silver',true),('Utility Bill','gold',true),('Utility Bill','platinum',true),
         ('Proof of Address','gold',true),('Proof of Address','platinum',true),
         ('Bank Statement','platinum',true)
       ON CONFLICT (document, tier) DO NOTHING`
    );

    // A loan product for the agric programme (DAFI / AgroPass input finance).
    await client.query(
      `INSERT INTO loan_products (name, programme_id, principal_max, interest_rate, tenor_months, provider)
       SELECT 'AgroPass Input Loan','AGRIC-DEMO-001',100000,0.10,6,'FCMB'
       WHERE NOT EXISTS (SELECT 1 FROM loan_products)`
    );

    // FCMB is ONE partner under the agric programme (the kickstart one), not the
    // whole programme. Others can be added later via /partners.
    const haveP = (await client.query(`SELECT 1 FROM partners LIMIT 1`)).rowCount;
    if (!haveP) {
      const fcmb = (await client.query(
        `INSERT INTO partners (name, kind, programme_id, status)
         VALUES ('FCMB','sponsor_bank','AGRIC-DEMO-001','active') RETURNING id`
      )).rows[0];
      await client.query(`UPDATE users SET partner_id=$1 WHERE login='agric.sponsor'`, [fcmb.id]);
    }

    // A default, non-blocking fraud rule (flags very large amounts for review).
    const haveR = (await client.query(`SELECT 1 FROM fraud_rules LIMIT 1`)).rowCount;
    if (!haveR) {
      await client.query(
        `INSERT INTO fraud_rules (name, kind, threshold, severity, active)
         VALUES ('Large amount review','amount_over',1000000,'review',true)`
      );
    }

    await client.query('COMMIT');
    console.log('seeded 6 roles + AGRIC-DEMO-001. Test password:', TEST_PASSWORD);
    console.log('WARNING: change the test password before any real pilot.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('seed failed:', e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
