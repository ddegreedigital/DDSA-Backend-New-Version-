// FCMB disbursement adapter. A payee needs a resolvable bank account
// (bank_code + 10-digit NUBAN); without one the transfer FAILS, exactly as a
// real NIP transfer would. When FCMB_API_BASE/FCMB_API_KEY are configured this
// is where the live HTTP call to FCMB's transfer API goes; until then it
// simulates the bank's accept/reject so the settlement flow is proven end to end.
const crypto = require('crypto');
const config = require('../../config');

function validAccount(account) {
  return !!(account && account.bank_code && account.nuban && /^\d{10}$/.test(String(account.nuban)));
}

module.exports = {
  name: 'fcmb',
  async disburse({ amount, account, payee }) {
    if (!validAccount(account)) {
      return { ok: false, reason: 'NO_BANK_ACCOUNT', amount, payee };
    }
    if (config.fcmb.apiBase && config.fcmb.apiKey) {
      // Live path (wired when credentials exist):
      //   POST {apiBase}/transfers { bank_code, nuban, amount, narration }
      //   -> { reference, status }
      // Left unimplemented on purpose until FCMB provisions the endpoint.
      throw new Error('FCMB live transfer not configured');
    }
    // Simulated accept: a NIP-style session reference.
    return { ok: true, ref: 'FCMB-NIP-' + crypto.randomUUID().slice(0, 10), amount, payee };
  },
};
