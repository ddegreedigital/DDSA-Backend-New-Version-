// Demo-data seeder (NOT for tests/CI). Drives the real API via the client SDK so
// every record is consistent, properly-settled state — giving the /console a
// lively dashboard for rep and partner demos. Run against a base-seeded DB with
// the server up:
//   node scripts/migrate.js && node scripts/seed.js
//   node src/server.js &            # or docker compose up
//   BASE=http://localhost:4000 node scripts/seed-demo.js
const { DDSAClient } = require('../client/ddsa-client');
const BASE = process.env.BASE || 'http://localhost:4000';
const PW = 'passwordpassword';
const PROG = process.env.DEMO_PROGRAMME || 'AGRIC-DEMO-001';

const log = (...a) => console.log('[seed-demo]', ...a);

async function settleFarmer(ops, agent, tl, gl, name) {
  const f = await agent.agent.enrolFarmer({ full_name: name, programme_id: PROG, bvn: '22200000000' });
  await agent.agent.submitFarmer(f.id);
  await tl.review.verify(f.id);
  await gl.review.approve(f.id);
  const prep = await agent.agent.prepareEarnings(f.id);
  const j = prep.journal.id;
  await ops.ops.allocate(j);
  await ops.ops.reserve(j);
  await ops.ops.confirmCollection(j, 'DEMO-' + name.replace(/\s+/g, ''));
  await ops.ops.execute(j);
  return f;
}

(async () => {
  const ops = new DDSAClient({ baseUrl: BASE }); await ops.login('ops.admin', PW);
  const agent = new DDSAClient({ baseUrl: BASE }); await agent.login('agent', PW);
  const tl = new DDSAClient({ baseUrl: BASE }); await tl.login('agric.teamlead', PW);
  const gl = new DDSAClient({ baseUrl: BASE }); await gl.login('agric.grouplead', PW);
  const amb = new DDSAClient({ baseUrl: BASE }); await amb.login('amb1', PW);

  // 5 fully-settled farmers (earnings + escrow + overrides populate)
  const settled = ['Amaka Obi', 'Bola Ade', 'Chinedu Eze', 'Deborah Musa', 'Emeka Nwosu'];
  for (const n of settled) { await settleFarmer(ops, agent, tl, gl, n); log('settled', n); }

  // 3 farmers left mid-pipeline so the review queue is lively
  for (const n of ['Fatima Bello', 'Gbenga Koya', 'Halima Sule']) {
    const f = await agent.agent.enrolFarmer({ full_name: n, programme_id: PROG, bvn: '22200000000' });
    await agent.agent.submitFarmer(f.id);                 // awaiting Team Lead verify
    log('submitted (awaiting review)', n);
  }

  // A payout batch through the full gate
  const batch = await ops.payouts.createBatch('agent_payout', 'cashless');
  if (Number(batch.total_amount) > 0) {
    await gl.payouts.approve(batch.id);
    await ops.payouts.execute(batch.id);
    log('payout batch executed:', batch.total_amount);
  }

  // An onboarding application progressed to VERIFIED (awaiting approval)
  const uniq = Date.now().toString().slice(-5);
  const app = await amb.onboarding.apply({ login: 'demo.recruit.' + uniq, full_name: 'Demo Recruit', role: 'agent', programme_id: PROG, territory: 'LGA-010', kyc_tier: 'silver', bvn: '22200000000', nin: '11100000000' });
  for (const d of ['NIN Slip', 'BVN Verification', 'Passport Photograph', 'Utility Bill']) await amb.onboarding.addDocument(app.id, d, 'ref://' + d);
  await tl.onboarding.verify(app.id);
  log('onboarding application verified (awaiting approval):', app.login);

  const dash = await ops.reports.summary();
  log('DONE — platform summary:', JSON.stringify(dash));
})().catch((e) => { console.error('[seed-demo] error:', e.message); process.exit(1); });
