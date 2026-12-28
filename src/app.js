const express = require('express');
const cors = require('cors');
const { errorHandler } = require('./middleware/error');

const app = express();
const helmet = require('helmet');
const { requestId, requestLogger } = require('./middleware/observability');
const { query } = require('./db');
app.use(helmet({ contentSecurityPolicy: false })); // security headers; CSP off so /console + /docs render
app.use(cors());
app.use(express.json({ limit: '1mb' })); // cap request bodies
app.use(requestId);                      // correlation id (X-Request-Id)
app.use(requestLogger);                  // one-line access log

// Liveness: the process is up (no dependencies checked).
app.get('/health', (req, res) => res.json({ ok: true, service: 'ddsa-backend' }));

// Readiness: the DB is reachable. Load balancers / Docker / K8s poll this.
app.get('/ready', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ready: true, db: 'up' });
  } catch (e) {
    res.status(503).json({ ready: false, db: 'down' });
  }
});

// Routes, grouped by role surface
app.use('/', require('./routes/docs.routes'));           // GET /openapi.json, GET /docs
app.use('/auth', require('./routes/auth.routes'));
app.use('/agent', require('./routes/farmers.routes'));   // EBPM: farmer flow
app.use('/tasks', require('./routes/tasks.routes'));      // PRPM: piece-rate tasks
app.use('/sectors', require('./routes/sectors.routes'));  // sector catalog (config)
app.use('/products', require('./routes/products.routes')); // sector x product catalogue
app.use('/kyc', require('./routes/kyc.routes'));          // KYC tiers + matrix
app.use('/programmes', require('./routes/programmes.routes')); // CSPE control surface
app.use('/network', require('./routes/network.routes')); // referral / override network
app.use('/lending', require('./routes/lending.routes')); // DAFI / AgroPass financing
app.use('/partners', require('./routes/partners.routes')); // partners under a programme
app.use('/risk', require('./routes/risk.routes'));       // risk & compliance
app.use('/escrow', require('./routes/escrow.routes'));   // escrow + reconciliation
app.use('/tax', require('./routes/tax.routes'));         // withholding tax
app.use('/payouts', require('./routes/payouts.routes')); // payout + remittance batches
app.use('/reports', require('./routes/reports.routes')); // statements & reporting
app.use('/notifications', require('./routes/notifications.routes')); // event log
app.use('/onboarding', require('./routes/onboarding.routes')); // recruitment + KYC
app.use('/privacy', require('./routes/privacy.routes'));   // NDPA data-subject rights
app.use('/consent', require('./routes/consent.routes'));   // NDPA consent ledger
app.use('/audit', require('./routes/audit.routes'));       // audit-trail query (accountability)
app.use('/review', require('./routes/review.routes'));
app.use('/ops', require('./routes/operations.routes'));
app.use('/partner', require('./routes/partner.routes'));
app.use('/offtake', require('./routes/offtake.routes'));

// 404 + errors
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use(errorHandler);

module.exports = app;
