// Payments / wallet payout adapter. STUBBED and disabled while cashless.
// When cashless is turned off, implement a real payout here (bank transfer or
// wallet provider) and make it idempotent on the settlement reference.

module.exports = {
  async payout(/* { userId, amount } */) {
    throw new Error('Payout disabled (cashless pilot)');
  },
};
