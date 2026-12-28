// FCMB adapter — disbursement and collection. STUBBED.
// In the cashless pilot this is never used for real money. Swap the stub for
// the real FCMB API once the AgroPass integration is signed (a partnership
// gate, independent of this build). Keep the same interface so nothing else
// in the core changes.

const config = require('../config');

module.exports = {
  live: Boolean(config.fcmb.apiBase),

  // Simulate a partner collection confirmation. Real impl: call FCMB, return
  // the bank reference and finance journal.
  async confirmCollection({ reference }) {
    return { ok: true, reference, simulated: true };
  },

  // Real impl: initiate disbursement to the beneficiary. Not called while cashless.
  async disburse(/* { beneficiary, amount } */) {
    throw new Error('FCMB disbursement not enabled (cashless pilot)');
  },
};
