// Cashless (simulated) disbursement — the pilot default. No real money moves;
// every disbursement "succeeds" and gets a traceable reference.
const crypto = require('crypto');

module.exports = {
  name: 'cashless',
  async disburse({ amount, account, payee }) {
    return { ok: true, ref: 'CASHLESS-' + crypto.randomUUID().slice(0, 8), amount, payee: payee || (account && account.name) };
  },
};
