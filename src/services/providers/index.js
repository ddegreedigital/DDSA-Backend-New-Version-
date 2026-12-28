// Disbursement provider registry. The provider is chosen per batch (falling
// back to the configured default), so the platform can run cashless while
// selected batches go through FCMB during rollout.
const config = require('../../config');
const cashless = require('./cashless');
const fcmb = require('./fcmb');

const PROVIDERS = { cashless, fcmb };

function get(name) {
  const p = PROVIDERS[name || config.paymentProvider];
  if (!p) throw new Error(`Unknown payment provider: ${name}`);
  return p;
}

module.exports = { get, names: Object.keys(PROVIDERS) };
