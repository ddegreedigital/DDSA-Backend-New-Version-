// Sector x product catalogue (MMP_SECTOR_CATALOG). Reference data: each sector's
// products, each with its own capture schema. A PRPM task can target a product.
const express = require('express');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { asyncHandler, ApiError } = require('../middleware/error');
const { audit } = require('../middleware/audit');
const roles = require('../lib/roles');

const router = express.Router();
router.use(authenticate);

// GET /products  (any signed-in)  -> catalogue, optionally ?sector=banking
router.get('/', asyncHandler(async (req, res) => {
  const { sector } = req.query;
  const { rows } = sector
    ? await query(`SELECT * FROM products WHERE sector = $1 ORDER BY name`, [sector])
    : await query(`SELECT * FROM products ORDER BY sector, name`);
  res.json(rows);
}));

// POST /products  (ops_admin)  -> add a product to a sector
router.post('/', requireRole(roles.OPS_ADMIN), asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.sector || !b.name) throw new ApiError(400, 'sector and name are required');
  const { rows } = await query(
    `INSERT INTO products (sector, name, tier, field_schema)
     VALUES ($1,$2,COALESCE($3,'Basic'),$4) RETURNING *`,
    [b.sector, b.name, b.tier, b.field_schema ? JSON.stringify(b.field_schema) : null]
  );
  await audit(req, 'product.create', 'product', rows[0].id);
  res.status(201).json(rows[0]);
}));

module.exports = router;
