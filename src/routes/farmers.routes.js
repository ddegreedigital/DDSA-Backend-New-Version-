// Field Agent routes. An agent sees only its own farmers.
const express = require('express');
const { parsePage, setPageHeaders } = require('../lib/pagination');
const { query, withTransaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const { FARMER } = require('../lib/status');
const roles = require('../lib/roles');
const cspe = require('../services/cspe');
const mat = require('../services/mat');
const { pool } = require('../db');

const router = express.Router();
router.use(authenticate, requireRole(roles.AGENT));

// Mask PII to last-four for any read.
function maskFarmer(f) {
  const last4 = (v) => (v ? `****${String(v).slice(-4)}` : null);
  return Object.assign({}, f, { nin: last4(f.nin), bvn: last4(f.bvn) });
}

async function ownFarmerOr404(agentId, farmerId) {
  const { rows } = await query(
    `SELECT * FROM farmers WHERE id = $1 AND agent_id = $2`,
    [farmerId, agentId]
  );
  if (!rows[0]) throw new ApiError(404, 'Farmer not found');
  return rows[0];
}

// GET /agent/farmers
router.get('/farmers', asyncHandler(async (req, res) => {
  const { limit, offset } = parsePage(req.query);
  const total = Number((await query(`SELECT COUNT(*)::int n FROM farmers WHERE agent_id=$1`, [req.user.sub])).rows[0].n);
  setPageHeaders(res, { total, limit, offset });
  const { rows } = await query(
    `SELECT * FROM farmers WHERE agent_id = $1 ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    [req.user.sub]
  );
  res.json(rows.map(maskFarmer));
}));

// POST /agent/farmers  -> enrol (DRAFT)
router.post('/farmers', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.full_name || !b.programme_id) {
    throw new ApiError(400, 'full_name and programme_id are required');
  }
  const prog = (await query(`SELECT active FROM programmes WHERE programme_id=$1`, [b.programme_id])).rows[0];
  if (!prog) throw new ApiError(404, 'Programme not found');
  if (!prog.active) throw new ApiError(409, 'Programme is not active', 'PROGRAMME_INACTIVE');
  const { rows } = await query(
    `INSERT INTO farmers
       (agent_id, programme_id, full_name, phone, gender, dob, state, lga, address, nin, bvn, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT') RETURNING *`,
    [req.user.sub, b.programme_id, b.full_name, b.phone, b.gender, b.dob,
     b.state, b.lga, b.address, b.nin, b.bvn]
  );
  await audit(req, 'farmer.enrol', 'farmer', rows[0].id);
  res.status(201).json(maskFarmer(rows[0]));
}));

// PUT /agent/farmers/:id  -> edit while DRAFT only
router.put('/farmers/:id', asyncHandler(async (req, res) => {
  const f = await ownFarmerOr404(req.user.sub, req.params.id);
  if (f.status !== FARMER.DRAFT) throw new ApiError(409, 'Only DRAFT records can be edited');
  const b = req.body || {};
  const { rows } = await query(
    `UPDATE farmers SET full_name=COALESCE($2,full_name), phone=COALESCE($3,phone),
       gender=COALESCE($4,gender), dob=COALESCE($5,dob), state=COALESCE($6,state),
       lga=COALESCE($7,lga), address=COALESCE($8,address), nin=COALESCE($9,nin),
       bvn=COALESCE($10,bvn), updated_at=now()
     WHERE id=$1 RETURNING *`,
    [f.id, b.full_name, b.phone, b.gender, b.dob, b.state, b.lga, b.address, b.nin, b.bvn]
  );
  res.json(maskFarmer(rows[0]));
}));

// POST /agent/farmers/:id/farm  -> map the farm
router.post('/farmers/:id/farm', asyncHandler(async (req, res) => {
  const f = await ownFarmerOr404(req.user.sub, req.params.id);
  const b = req.body || {};
  const { rows } = await query(
    `INSERT INTO farms (farmer_id, latitude, longitude, size_ha, crop, season)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [f.id, b.latitude, b.longitude, b.size_ha, b.crop, b.season]
  );
  res.status(201).json(rows[0]);
}));

// POST /agent/farmers/:id/eop  -> capture Economics of Production (DRAFT)
router.post('/farmers/:id/eop', asyncHandler(async (req, res) => {
  const f = await ownFarmerOr404(req.user.sub, req.params.id);
  const b = req.body || {};
  const { rows } = await query(
    `INSERT INTO eop (farmer_id, programme_id, input_cost, labour_cost, land_prep_cost,
        logistics_cost, expected_yield_kg, commodity_price, gross_margin, net_margin,
        financing_required, repayment_plan)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [f.id, f.programme_id, b.input_cost, b.labour_cost, b.land_prep_cost, b.logistics_cost,
     b.expected_yield_kg, b.commodity_price, b.gross_margin, b.net_margin,
     b.financing_required, b.repayment_plan]
  );
  await audit(req, 'farmer.eop', 'farmer', f.id);
  res.status(201).json(rows[0]);
}));

// POST /agent/farmers/:id/submit  -> DRAFT -> SUBMITTED, then locked for the agent
router.post('/farmers/:id/submit', asyncHandler(async (req, res) => {
  const f = await ownFarmerOr404(req.user.sub, req.params.id);
  if (f.status !== FARMER.DRAFT) throw new ApiError(409, 'Only DRAFT records can be submitted');
  const { rows } = await query(
    `UPDATE farmers SET status='SUBMITTED', updated_at=now() WHERE id=$1 RETURNING *`,
    [f.id]
  );
  await audit(req, 'farmer.submit', 'farmer', f.id);
  res.json(maskFarmer(rows[0]));
}));

// POST /agent/farmers/:id/prepare-earnings  -> APPROVED farmer: write ledger + open journal
router.post('/farmers/:id/prepare-earnings', asyncHandler(async (req, res) => {
  const f = await ownFarmerOr404(req.user.sub, req.params.id);
  if (f.status !== FARMER.APPROVED) throw new ApiError(409, 'Farmer is not APPROVED');
  if (f.earnings_prepared) throw new ApiError(409, 'Earnings already prepared');

  const result = await withTransaction(async (client) => {
    // EBPM activation: an approved farmer becomes a settleable unit via CSPE.
    const { ledger, journal } = await cspe.activate(client, {
      programmeId: f.programme_id, agentId: req.user.sub,
      sourceType: 'farmer', sourceId: f.id, farmerId: f.id,
    });
    await client.query(
      `UPDATE farmers SET earnings_prepared = true, updated_at=now() WHERE id=$1`,
      [f.id]
    );
    return { ledger, journal };
  });
  await audit(req, 'farmer.prepare_earnings', 'farmer', f.id);
  res.json({ status: 'prepared', ledger: result.ledger, journal: result.journal });
}));

// GET /agent/wallet
router.get('/wallet', asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT * FROM wallets WHERE user_id = $1`, [req.user.sub]);
  res.json(rows[0] || { balance_accrued: 0, balance_available: 0 });
}));

// GET /agent/profile  -> the agent's type and capabilities
router.get('/profile', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT id, login, full_name, role, agent_type, capabilities, territory FROM users WHERE id = $1`,
    [req.user.sub]
  );
  res.json(rows[0] || null);
}));

// GET /agent/mat  -> current MAT cycle: jobs vs target, met, KPI boost
router.get('/mat', asyncHandler(async (req, res) => {
  res.json(await mat.current(pool, req.user.sub));
}));

module.exports = router;
