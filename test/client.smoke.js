// Smoke test for the DDSA API client — drives a full flow THROUGH the client
// (not raw fetch) against the live server, proving the SDK is wired correctly.
const { DDSAClient, DDSAError } = require('../client/ddsa-client');

const BASE = process.env.BASE || 'http://localhost:4000';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m); } else { fail++; console.log('  FAIL', m); } };

(async () => {
  console.log('# DDSA client SDK smoke test');

  // Auth + a thrown DDSAError on bad credentials
  const ops = new DDSAClient({ baseUrl: BASE });
  await ops.login('ops.admin', 'passwordpassword');
  ok(!!ops.token, 'login() captures the JWT on the client');
  let threw = null;
  try { await new DDSAClient({ baseUrl: BASE }).login('ops.admin', 'wrong'); } catch (e) { threw = e; }
  ok(threw instanceof DDSAError && threw.status === 401, 'a bad login throws DDSAError(401)');

  // Read models through the client
  const progs = await ops.programmes.list();
  ok(Array.isArray(progs) && progs.some((p) => p.programme_id === 'AGRIC-DEMO-001'), 'programmes.list() returns the seeded programme');
  const dash = await ops.ops.dashboard();
  ok(dash && Array.isArray(dash.programmes_by_model), 'ops.dashboard() returns grouped programmes');

  // Field flow via the client: enrol -> submit -> review -> settle
  const agent = new DDSAClient({ baseUrl: BASE });
  await agent.login('agent', 'passwordpassword');
  const tl = new DDSAClient({ baseUrl: BASE }); await tl.login('agric.teamlead', 'passwordpassword');
  const gl = new DDSAClient({ baseUrl: BASE }); await gl.login('agric.grouplead', 'passwordpassword');

  const farmer = await agent.agent.enrolFarmer({ full_name: 'SDK Farmer', programme_id: 'AGRIC-DEMO-001', bvn: '22222222222' });
  ok(farmer.status === 'DRAFT' && String(farmer.bvn).startsWith('****'), 'agent.enrolFarmer() enrols with PII masked');
  await agent.agent.submitFarmer(farmer.id);
  await tl.review.verify(farmer.id);
  await gl.review.approve(farmer.id);
  const prep = await agent.agent.prepareEarnings(farmer.id);
  ok(Number(prep.ledger.agent_share) === 225, 'agent.prepareEarnings() -> agent share 225');
  const j = prep.journal.id;
  await ops.ops.allocate(j);
  await ops.ops.reserve(j);
  await ops.ops.confirmCollection(j, 'SDK-REF');
  const exec = await ops.ops.execute(j);
  ok(exec.journal.stage === 'WALLET', 'ops settlement via the client reaches WALLET');
  const wallet = await agent.agent.wallet();
  ok(Number(wallet.balance_accrued) === 225, 'agent.wallet() shows the accrued 225');

  // Payout with the approval gate, via the client
  const batch = await ops.payouts.createBatch('agent_payout', 'cashless');
  ok(Number(batch.total_amount) > 0, 'payouts.createBatch() sweeps accruals');
  let gateErr = null;
  try { await ops.payouts.execute(batch.id); } catch (e) { gateErr = e; }
  ok(gateErr instanceof DDSAError && gateErr.status === 409, 'execute before approval throws DDSAError(409)');
  await gl.payouts.approve(batch.id);
  const done = await ops.payouts.execute(batch.id);
  ok(done.status === 'EXECUTED', 'approved batch executes via the client');

  // Reporting + docs through the client
  const stmt = await agent.reports.myStatement();
  ok(Number(stmt.paid_out) === 225, 'reports.myStatement() shows 225 paid out');
  const spec = await ops.docs.openapi();
  ok(spec.openapi && Object.keys(spec.paths).length >= 80, 'docs.openapi() returns the live spec');

  // NDPA / compliance groups via the client
  const agentId = (await agent.reports.myStatement()).earner.id;
  const audit = await ops.audit.list({ limit: 5 });
  ok(audit.total > 0 && Array.isArray(audit.entries), 'audit.list() returns the trail via the client');
  ok((await ops.audit.actions()).some((a) => a.action === 'settlement.execute'), 'audit.actions() summarises actions');
  const grant = await ops.consent.grant({ subject_type: 'user', subject_id: agentId, purpose: 'sdk-demo' });
  ok(grant.action === 'GRANTED', 'consent.grant() records consent via the client');
  ok((await ops.consent.state('user', agentId)).some((p) => p.purpose === 'sdk-demo' && p.status === 'active'), 'consent.state() shows it active');
  ok((await ops.privacy.export(agentId)).subject.id === agentId, 'privacy.export() returns the DSAR package');

  console.log(`\n==== CLIENT SMOKE: ${pass} passed, ${fail} failed ====`);
  if (fail) process.exit(1);
})().catch((e) => { console.error('SMOKE ERROR', e); process.exit(1); });
