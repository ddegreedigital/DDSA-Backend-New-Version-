// End-to-end test of the DDSA backend against the live local Postgres.
const BASE = 'http://localhost:4000';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m); } else { fail++; console.log('  FAIL', m); } };

async function call(method, path, token, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const login = async (l) => (await call('POST', '/auth/login', null, { login: l, password: 'passwordpassword' })).body.token;

(async () => {
  console.log('\n# Auth + RBAC');
  const agent = await login('agent');
  const tl = await login('agric.teamlead');
  const gl = await login('agric.grouplead');
  const ops = await login('ops.admin');
  const sponsor = await login('agric.sponsor');
  ok(agent && tl && gl && ops && sponsor, 'all six roles log in');

  // helper: take a fresh agric farmer all the way to execute, return that response
  async function settleFreshFarmer(name) {
    const ff = (await call('POST', '/agent/farmers', agent, { full_name: name, programme_id: 'AGRIC-DEMO-001' })).body;
    await call('POST', `/agent/farmers/${ff.id}/submit`, agent);
    await call('POST', `/review/farmers/${ff.id}/verify`, tl);
    await call('POST', `/review/farmers/${ff.id}/approve`, gl);
    const j = (await call('POST', `/agent/farmers/${ff.id}/prepare-earnings`, agent)).body.journal.id;
    await call('POST', `/ops/work/${j}/allocate`, ops);
    await call('POST', `/ops/work/${j}/reserve`, ops);
    await call('POST', `/ops/work/${j}/confirm-collection`, ops, { reference: 'UAT-HOLD' });
    return call('POST', `/ops/work/${j}/execute`, ops);
  }
  ok((await call('POST', '/auth/login', null, { login: 'agent', password: 'wrong' })).status === 401, 'bad password -> 401');
  ok((await call('GET', '/ops/work', agent)).status === 403, 'agent hitting /ops/work -> 403 (RBAC)');

  console.log('\n# EBPM: farmer enrol -> settle');
  const f = await call('POST', '/agent/farmers', agent, { full_name: 'Test Farmer E2E', programme_id: 'AGRIC-DEMO-001', bvn: '22222222222', nin: '11111111111' });
  ok(f.status === 201 && f.body.status === 'DRAFT', 'enrol -> DRAFT');
  ok(f.body.bvn && f.body.bvn.startsWith('****'), 'PII masked in response (' + f.body.bvn + ')');
  const fid = f.body.id;
  await call('POST', `/agent/farmers/${fid}/eop`, agent, { input_cost: 10000, expected_yield_kg: 1200, commodity_price: 300 });
  ok((await call('POST', `/agent/farmers/${fid}/submit`, agent)).body.status === 'SUBMITTED', 'submit -> SUBMITTED');
  const q1 = await call('GET', '/review/queue', tl);
  ok(q1.body.some(r => r.id === fid), 'team lead queue shows the SUBMITTED farmer');
  ok((await call('POST', `/review/farmers/${fid}/verify`, tl)).body.status === 'VERIFIED', 'team lead verify -> VERIFIED');
  ok((await call('POST', `/review/farmers/${fid}/approve`, tl)).status === 403, 'team lead cannot approve -> 403');
  ok((await call('POST', `/review/farmers/${fid}/approve`, gl)).body.status === 'APPROVED', 'group lead approve -> APPROVED');
  const prep = await call('POST', `/agent/farmers/${fid}/prepare-earnings`, agent);
  ok(prep.body.ledger && Number(prep.body.ledger.agent_share) === 225, 'prepare -> ledger agent_share = 225 (50% of 450)');
  const jid = prep.body.journal.id;

  console.log('\n# Settlement + the collection gate');
  const alloc = await call('POST', `/ops/work/${jid}/allocate`, ops);
  ok(Number(alloc.body.split.gam_pool_share) === 45, 'allocate -> GAM pool = 45');
  await call('POST', `/ops/work/${jid}/reserve`, ops);
  ok((await call('POST', `/ops/work/${jid}/execute`, ops)).status === 409, 'execute before collection -> 409 BLOCKED (the gate)');
  await call('POST', `/ops/work/${jid}/confirm-collection`, ops, { reference: 'UAT-E2E-001' });
  const exec = await call('POST', `/ops/work/${jid}/execute`, ops);
  ok(exec.body.journal.stage === 'WALLET', 'confirm then execute -> WALLET');
  const w1 = await call('GET', '/agent/wallet', agent);
  ok(Number(w1.body.balance_accrued) === 225, 'agent wallet accrued = 225 (cashless)');

  console.log('\n# PRPM: a banking task -> same wallet via CSPE');
  const tasks = await call('GET', '/tasks', agent);
  ok(tasks.body.length >= 2, 'open PRPM tasks listed (' + tasks.body.length + ')');
  const tid = tasks.body[0].id;
  await call('POST', `/tasks/${tid}/claim`, agent);
  await call('POST', `/tasks/${tid}/submit`, agent, { details: { account_type: 'savings', bvn: '22222222222' } });
  const tv = await call('POST', `/tasks/${tid}/verify`, tl);
  ok(Number(tv.body.ledger.agent_share) === 300, 'task verify -> ledger agent_share = 300 (50% of 600 bank rate)');
  const tjid = tv.body.journal.id;
  const work = await call('GET', '/ops/work', ops);
  ok(work.body.some(r => r.journal_id === tjid && r.processing_model === 'PRPM'), 'ops work list shows the PRPM activation');
  await call('POST', `/ops/work/${tjid}/allocate`, ops);
  await call('POST', `/ops/work/${tjid}/reserve`, ops);
  await call('POST', `/ops/work/${tjid}/confirm-collection`, ops, { reference: 'UAT-E2E-002' });
  await call('POST', `/ops/work/${tjid}/execute`, ops);
  const w2 = await call('GET', '/agent/wallet', agent);
  ok(Number(w2.body.balance_accrued) === 525, 'wallet now 525 (225 agric + 300 bank) — one wallet, two models');

  console.log('\n# MAT cycle, products, KYC, sponsor, dashboard');
  const m = await call('GET', '/agent/mat', agent);
  ok(m.body.jobs === 2, 'MAT cycle counted 2 jobs');
  ok((await call('GET', '/products', agent)).body.length >= 5, 'product catalogue served');
  const kyc = await call('GET', '/kyc/matrix', agent);
  ok(kyc.body.tiers.length === 4 && kyc.body.documents.length >= 5, 'KYC matrix: 4 tiers + documents');
  const col = await call('GET', '/partner/collection', sponsor);
  ok(col.body.some(r => r.collection_ref === 'UAT-E2E-001'), 'sponsor sees the realised agric activation');
  const dash = await call('GET', '/ops/dashboard', ops);
  ok(dash.body.programmes_by_model.length >= 2, 'dashboard: programmes grouped by model');
  ok(Number(dash.body.wallet_totals.total_accrued) === 787.5, 'dashboard total accrued = 787.5 (agent 525 + amb 157.5 + super 105)');

  console.log('\n# Referral/override network');
  const saTok = await login('super1'); const ambTok = await login('amb1');
  const ambW = await call('GET', '/network/wallet', ambTok);
  ok(Number(ambW.body.wallet.balance_accrued) === 157.5, 'ambassador override wallet = 157.5 (15% of 450+600)');
  ok(ambW.body.overrides.length === 2, 'two override records for the ambassador');
  const saW = await call('GET', '/network/wallet', saTok);
  ok(Number(saW.body.wallet.balance_accrued) === 105, 'super-agent override wallet = 105 (10% of 450+600)');
  const dl = await call('GET', '/network/downline', ambTok);
  ok(dl.body.some(d => d.login === 'agent'), 'ambassador downline shows the linked agent');
  ok((await call('GET', '/network/wallet', agent)).status === 403, 'agent cannot hit /network/wallet (RBAC)');

  console.log('\n# Lending (DAFI) with the EOP gate');
  const prods = await call('GET', '/lending/products', ops);
  ok(prods.body.length >= 1, 'loan product listed');
  const app = await call('POST', '/lending/applications', agent, { farmer_id: fid, product_id: prods.body[0].id, amount: 50000 });
  ok(app.status === 201 && app.body.status === 'APPLIED', 'loan application -> APPLIED');
  ok(!!app.body.eop_id, 'application linked to the farmer EOP');
  ok((await call('POST', `/lending/applications/${app.body.id}/approve`, ops)).status === 409, 'approve blocked until EOP approved (409 EOP gate)');
  await call('POST', `/lending/eop/${app.body.eop_id}/approve`, ops);
  ok((await call('POST', `/lending/applications/${app.body.id}/approve`, ops)).body.status === 'APPROVED', 'EOP approved -> application APPROVED');
  const dis = await call('POST', `/lending/applications/${app.body.id}/disburse`, ops);
  ok(dis.body.loan && dis.body.schedule.length === 6, 'disburse -> loan + 6-installment schedule');
  ok(Number(dis.body.loan.total_due) === 55000, 'total due = 55000 (50000 + 10%)');
  ok((await call('POST', `/lending/repayment/${dis.body.schedule[0].id}/pay`, ops)).body.paid === true, 'repayment installment marked paid');

  console.log('\n# Partners under a programme (FCMB is one of many)');
  let parts = await call('GET', '/partners?programme=AGRIC-DEMO-001', ops);
  ok(parts.body.some(p => p.name === 'FCMB'), 'FCMB listed as one partner under agric');
  await call('POST', '/partners', ops, { name: 'Ecobank', kind: 'sponsor_bank', programme_id: 'AGRIC-DEMO-001', status: 'planned' });
  parts = await call('GET', '/partners?programme=AGRIC-DEMO-001', ops);
  ok(parts.body.length >= 2, 'programme now holds multiple partners (FCMB + Ecobank)');

  console.log('\n# Withholding tax (WHT)');
  const agentId = w2.body.user_id;
  const prof = await call('POST', '/tax/profiles', ops, { user_id: agentId, tin: '12345678-0001', kind: 'individual', wht_rate: 0.05 });
  ok(prof.status === 201 && Number(prof.body.wht_rate) === 0.05, 'ops sets a 5% WHT profile for the agent');
  const freeTasks = await call('GET', '/tasks', agent);
  const ttid = freeTasks.body[0].id;
  await call('POST', `/tasks/${ttid}/claim`, agent);
  await call('POST', `/tasks/${ttid}/submit`, agent, { details: { account_type: 'current', bvn: '22222222222' } });
  const ttj = (await call('POST', `/tasks/${ttid}/verify`, tl)).body.journal.id;
  const wBefore = Number((await call('GET', '/agent/wallet', agent)).body.balance_accrued);
  await call('POST', `/ops/work/${ttj}/allocate`, ops);
  await call('POST', `/ops/work/${ttj}/reserve`, ops);
  await call('POST', `/ops/work/${ttj}/confirm-collection`, ops, { reference: 'UAT-WHT-001' });
  await call('POST', `/ops/work/${ttj}/execute`, ops);
  const wAfter = Number((await call('GET', '/agent/wallet', agent)).body.balance_accrued);
  ok(Math.abs((wAfter - wBefore) - 285) < 0.01, 'agent credited NET of 5% WHT (285 of a 300 share)');
  const wh = await call('GET', `/tax/withholdings?user_id=${agentId}`, ops);
  ok(Math.abs(wh.body.total_wht - 15) < 0.01, '15 withheld and logged in the FIRS remittance ledger');
  const me = await call('GET', '/tax/me', agent);
  ok(me.body.profile && Math.abs(me.body.total_wht - 15) < 0.01, 'agent sees own WHT position via /tax/me');

  console.log('\n# Risk & compliance');
  ok((await call('GET', '/risk/rules', ops)).body.length >= 1, 'default fraud rule present');
  ok((await call('GET', '/risk/flags', agent)).status === 403, 'agent cannot see risk flags (RBAC)');
  ok((await call('POST', '/risk/evaluate', ops, { amount: 200 })).body.blocked === false, 'review-only rule does not block a small amount');
  await call('POST', '/risk/rules', ops, { name: 'Block over 100', threshold: 100, severity: 'block' });
  const ev2 = await call('POST', '/risk/evaluate', ops, { amount: 500 });
  ok(ev2.body.blocked === true && ev2.body.flags.length >= 1, 'block rule flags + blocks an amount over threshold');
  const flags = await call('GET', '/risk/flags', ops);
  ok(flags.body.length >= 1, 'fraud flags recorded');
  ok((await call('POST', `/risk/flags/${flags.body[0].id}/resolve`, ops)).body.status === 'resolved', 'flag resolved');
  ok((await call('POST', '/risk/disputes', ops, { subject_type: 'journal', subject_id: jid, reason: 'test dispute' })).status === 201, 'dispute logged');
  ok((await call('POST', '/risk/geofence', ops, { name: 'Lagos LGA-001', latitude: 6.6, longitude: 3.3, radius_km: 25 })).status === 201, 'geo-fence created');

  console.log('\n# Fraud HOLD blocks a live settlement at execute');
  const held = await settleFreshFarmer('Blocked Farmer E2E');
  ok(held.status === 409, 'execute held for fraud review (409 FRAUD_HOLD) with the block rule active');

  console.log('\n# Escrow & reconciliation');
  const esc = await call('GET', '/escrow', ops);
  ok(esc.body.some(a => a.programme_id === 'AGRIC-DEMO-001'), 'escrow account exists for agric');
  const rec = await call('GET', '/escrow/AGRIC-DEMO-001/reconcile', ops);
  ok(rec.body.balanced === true, 'agric escrow reconciles (balanced)');
  ok(Number(rec.body.collected) === 900 && Number(rec.body.disbursed) === 450 && Number(rec.body.balance) === 450,
    'agric: collected 900, disbursed 450, 450 held (the fraud-held activation)');
  const recB = await call('GET', '/escrow/BANK-DEMO-001/reconcile', ops);
  ok(Number(recB.body.balance) === 0, 'banking escrow nets to 0 after settle');
  const adj = await call('POST', '/escrow/AGRIC-DEMO-001/adjust', ops, { amount: 100, note: 'bank discrepancy' });
  ok(adj.body.balanced === false && Math.abs(Number(adj.body.break_amount) - 100) < 0.01,
    'a bank adjustment is surfaced as a reconciliation break (100)');

  console.log('\n# Payout & remittance with the approval gate');
  const beforeW = await call('GET', '/agent/wallet', agent);
  const accruedBefore = Number(beforeW.body.balance_accrued);
  const batch = await call('POST', '/payouts/batches', ops, { kind: 'agent_payout' });
  ok(batch.body.status === 'DRAFT' && Number(batch.body.total_amount) > 0, 'ops drafts an agent payout batch by sweeping accruals');
  const sweptAgent = await call('GET', '/agent/wallet', agent);
  ok(Number(sweptAgent.body.balance_accrued) === 0 && Number(sweptAgent.body.balance_reserved) === accruedBefore,
    'swept: agent accrued -> reserved, awaiting approval');
  ok((await call('POST', `/payouts/batches/${batch.body.id}/execute`, ops)).status === 409, 'execute before approval -> 409 (gate)');
  ok((await call('POST', `/payouts/batches/${batch.body.id}/approve`, ops)).status === 403, 'ops (the creator role) cannot approve -> 403 (segregation of duties)');
  ok((await call('POST', `/payouts/batches/${batch.body.id}/approve`, gl)).body.status === 'APPROVED', 'group lead approves the batch');
  ok((await call('POST', `/payouts/batches/${batch.body.id}/execute`, ops)).body.status === 'EXECUTED', 'approved batch executes');
  const paidW = await call('GET', '/agent/wallet', agent);
  ok(Number(paidW.body.balance_reserved) === 0 && Number(paidW.body.balance_available) === accruedBefore,
    'executed: agent reserved -> available (disbursed)');
  ok(Number((await call('POST', '/payouts/batches', ops, { kind: 'agent_payout' })).body.total_amount) === 0,
    'a second sweep finds nothing (no double-pay)');
  const rem = await call('POST', '/payouts/batches', ops, { kind: 'wht_remittance' });
  ok(Math.abs(Number(rem.body.total_amount) - 15) < 0.01, 'WHT remittance batch totals the withheld 15 (payable to FIRS)');
  await call('POST', `/payouts/batches/${rem.body.id}/approve`, gl);
  ok((await call('POST', `/payouts/batches/${rem.body.id}/execute`, ops)).body.status === 'EXECUTED', 'WHT remittance executes');
  ok(Number((await call('POST', '/payouts/batches', ops, { kind: 'wht_remittance' })).body.total_amount) === 0,
    'remitted WHT is not swept twice');

  console.log('\n# Statements & reporting');
  const st = await call('GET', '/reports/statement/me', agent);
  ok(Number(st.body.agent_earnings) === 825, 'agent statement: gross agent earnings = 825 (225 + 300 + 300, executed only)');
  ok(Number(st.body.wht_withheld) === 15 && Number(st.body.net_earned) === 810, 'statement: WHT 15, net earned 810');
  ok(Number(st.body.paid_out) === 810 && Number(st.body.wallet.available) === 810, 'statement: 810 paid out, now available');
  ok((await call('GET', `/reports/statement/${agentId}`, ops)).body.net_earned === st.body.net_earned, 'ops can pull the same statement for the agent');
  ok((await call('GET', `/reports/statement/${agentId}`, agent)).status === 403, 'an earner cannot read another earner statement (RBAC)');
  const ps = await call('GET', '/reports/programme/AGRIC-DEMO-001', ops);
  ok(Number(ps.body.commission.agent) === 225 && Number(ps.body.realised_activations) === 1, 'programme report: one realised agric activation, agent commission 225');
  ok(Number(ps.body.escrow.collected) === 900 && Number(ps.body.escrow.disbursed) === 450, 'programme report: escrow collected 900, disbursed 450');
  const sum = await call('GET', '/reports/summary', ops);
  ok(Number(sum.body.wht.withheld) === 15 && Number(sum.body.wht.remitted) === 15 && Number(sum.body.wht.outstanding) === 0, 'platform report: WHT fully withheld and remitted (0 outstanding)');
  ok(Number(sum.body.pending_in_wallets) === 0, 'platform report: nothing left pending in wallets after payout');

  console.log('\n# Notifications & event log');
  const notifs = await call('GET', '/notifications', agent);
  ok(notifs.body.some(nn => nn.type === 'settlement.executed'), 'agent has settlement.executed notifications');
  ok(notifs.body.some(nn => nn.type === 'payout.paid'), 'agent was notified its payout was disbursed');
  ok(notifs.body.some(nn => nn.type === 'loan.disbursed'), 'agent was notified of the loan disbursement');
  const glNotifs = await call('GET', '/notifications', gl);
  ok(glNotifs.body.length === 0, 'the group lead (approver, not a payee) has none of the agent events (per-user scoping)');
  const opsNotifs = await call('GET', '/notifications', ops);
  ok(opsNotifs.body.some(nn => nn.type === 'payout.approved'), 'ops (batch creator) was notified of approval');
  const cnt = await call('GET', '/notifications/unread-count', agent);
  ok(cnt.body.unread === notifs.body.length, 'unread count matches the agent feed');
  const one = notifs.body[0].id;
  ok((await call('POST', `/notifications/${one}/read`, agent)).body.updated === 1, 'mark one notification read');
  ok((await call('POST', `/notifications/${one}/read`, gl)).body.updated === 0, 'cannot mark another user\'s notification read (scoping)');
  await call('POST', '/notifications/read-all', agent);
  ok((await call('GET', '/notifications/unread-count', agent)).body.unread === 0, 'read-all clears the unread count');

  console.log('\n# FCMB disbursement adapter (provider, failure + retry)');
  const ambId = ambW.body.wallet.user_id;
  const saId = saW.body.wallet.user_id;
  // clear the block rule left active by the risk section so a fresh activation can settle
  const blockRules = (await call('GET', '/risk/rules', ops)).body.filter(r => r.severity === 'block');
  for (const r of blockRules) await call('POST', `/risk/rules/${r.id}/active`, ops, { active: false });
  // fresh accrual so there is money to push through the bank adapter
  const ft2 = await call('GET', '/tasks', agent);
  const bt = ft2.body[0].id;
  await call('POST', `/tasks/${bt}/claim`, agent);
  await call('POST', `/tasks/${bt}/submit`, agent, { details: { account_type: 'savings', bvn: '22222222222' } });
  const btj = (await call('POST', `/tasks/${bt}/verify`, tl)).body.journal.id;
  await call('POST', `/ops/work/${btj}/allocate`, ops);
  await call('POST', `/ops/work/${btj}/reserve`, ops);
  await call('POST', `/ops/work/${btj}/confirm-collection`, ops, { reference: 'UAT-FCMB-001' });
  await call('POST', `/ops/work/${btj}/execute`, ops);

  const fb = await call('POST', '/payouts/batches', ops, { kind: 'agent_payout', provider: 'fcmb' });
  ok(fb.body.provider === 'fcmb' && Number(fb.body.total_amount) > 0, 'payout batch created on the FCMB provider');
  await call('POST', `/payouts/batches/${fb.body.id}/approve`, gl);
  const fx = await call('POST', `/payouts/batches/${fb.body.id}/execute`, ops);
  ok(fx.body.status === 'PARTIAL', 'FCMB batch is PARTIAL — payees without a bank account could not be paid');
  const agentItem = fx.body.items.find(it => it.user_id === agentId);
  ok(agentItem.status === 'PAID' && /^FCMB-NIP-/.test(agentItem.provider_ref), 'agent (NUBAN on file) was paid with an FCMB reference');
  const ambItem = fx.body.items.find(it => it.user_id === ambId);
  ok(ambItem.status === 'FAILED' && ambItem.failure_reason === 'NO_BANK_ACCOUNT', 'upline with no account FAILED (NO_BANK_ACCOUNT)');
  ok(Number((await call('GET', '/network/wallet', ambTok)).body.wallet.balance_reserved) === Number(ambItem.amount), 'failed payee funds stay reserved (= the failed item amount), not disbursed');
  // fix the accounts, then re-execute: only the failed items are retried
  await call('POST', `/payouts/payees/${ambId}/account`, ops, { bank_code: '214', nuban: '1112223334' });
  await call('POST', `/payouts/payees/${saId}/account`, ops, { bank_code: '214', nuban: '4445556667' });
  const fx2 = await call('POST', `/payouts/batches/${fb.body.id}/execute`, ops);
  ok(fx2.body.status === 'EXECUTED', 'after fixing the accounts, re-execute clears the batch to EXECUTED');
  ok(fx2.body.items.every(it => it.status === 'PAID'), 'every item now PAID (retry skipped the already-paid agent)');
  ok(Number((await call('GET', '/network/wallet', ambTok)).body.wallet.balance_reserved) === 0, 'reserved funds released once the retry succeeds');

  console.log('\n# Onboarding & KYC submission');
  const appRes = await call('POST', '/onboarding/apply', ambTok, {
    full_name: 'Recruit One', login: 'recruit1', phone: '08030000000', role: 'agent',
    programme_id: 'AGRIC-DEMO-001', territory: 'LGA-001', kyc_tier: 'silver', bvn: '22200000000', nin: '11100000000',
  });
  ok(appRes.status === 201 && appRes.body.status === 'SUBMITTED', 'ambassador submits an agent onboarding application');
  ok(String(appRes.body.bvn).startsWith('****'), 'applicant PII masked in the response');
  ok((await call('POST', '/onboarding/apply', agent, { full_name: 'X', login: 'x1', kyc_tier: 'silver' })).status === 403, 'a field agent cannot recruit (RBAC)');
  const appId = appRes.body.id;
  ok((await call('POST', `/onboarding/${appId}/verify`, tl)).status === 409, 'verify blocked until the tier KYC is complete (409 KYC_INCOMPLETE)');
  for (const d of ['NIN Slip', 'BVN Verification', 'Passport Photograph', 'Utility Bill']) {
    await call('POST', `/onboarding/${appId}/documents`, ambTok, { document: d, reference: 'ref://' + d });
  }
  ok((await call('POST', `/onboarding/${appId}/verify`, tl)).body.status === 'VERIFIED', 'team lead verifies once silver KYC documents are complete');
  ok((await call('POST', `/onboarding/${appId}/approve`, tl)).status === 403, 'team lead cannot approve onboarding (RBAC)');
  ok((await call('POST', '/auth/login', null, { login: 'recruit1', password: 'anything' })).status === 401, 'recruit cannot log in before approval');
  const appr = await call('POST', `/onboarding/${appId}/approve`, gl);
  ok(appr.body.status === 'APPROVED' && !!appr.body.temp_password, 'group lead approves -> account created with a one-time password');
  const rtok = (await call('POST', '/auth/login', null, { login: 'recruit1', password: appr.body.temp_password })).body.token;
  ok(!!rtok, 'the recruit can log in after approval');
  ok((await call('GET', '/network/downline', ambTok)).body.some(d => d.login === 'recruit1'), 'the new agent appears under the recruiting ambassador');
  ok((await call('GET', '/notifications', ambTok)).body.some(nn => nn.type === 'onboarding.approved'), 'the recruiter is notified the recruit was approved');

  console.log('\n# Loan repayment & collections');
  const loanId = dis.body.loan.id;
  const stm = await call('GET', `/lending/loans/${loanId}/statement`, ops);
  ok(Number(stm.body.outstanding) === 45833.33 && stm.body.status === 'ACTIVE', 'loan statement: outstanding 45833.33 after the first installment');
  ok(stm.body.in_arrears === false && Number(stm.body.arrears) === 0, 'no arrears while installments are not yet due');
  const p1 = await call('POST', `/lending/loans/${loanId}/repay`, ops, { amount: 5000, reference: 'RPY-1' });
  ok(Number(p1.body.outstanding) === 40833.33 && p1.body.status === 'ACTIVE', 'partial repayment reduces outstanding; loan stays ACTIVE');
  ok((await call('POST', `/lending/loans/${loanId}/repay`, ops, { amount: 999999 })).status === 409, 'overpayment beyond the outstanding balance is refused (409)');
  const p2 = await call('POST', `/lending/loans/${loanId}/repay`, ops, { amount: 40833.33, reference: 'RPY-2' });
  ok(Number(p2.body.outstanding) === 0 && p2.body.status === 'REPAID', 'final repayment clears the loan to REPAID');
  ok((await call('POST', `/lending/loans/${loanId}/default`, ops)).status === 409, 'a repaid loan cannot be marked defaulted');
  ok((await call('GET', '/notifications', agent)).body.some(nn => nn.type === 'loan.repaid'), 'agent notified the loan was fully repaid');
  const pf = await call('GET', '/lending/collections/portfolio', ops);
  ok(Number(pf.body.total_collected) === 55000 && Number(pf.body.outstanding) === 0, 'portfolio: 55000 collected, 0 outstanding');
  ok(pf.body.repaid_loans === 1 && Number(pf.body.portfolio_at_risk) === 0, 'portfolio: one repaid loan, PAR 0');

  console.log('\n# API docs (OpenAPI + Swagger UI)');
  const spec = await call('GET', '/openapi.json');
  ok(spec.status === 200 && spec.body.openapi && Object.keys(spec.body.paths).length >= 80, `GET /openapi.json serves a valid spec (${Object.keys(spec.body.paths || {}).length} paths)`);
  ok(!!spec.body.paths['/payouts/batches'] && !!spec.body.paths['/lending/loans/{id}/repay'] && !!spec.body.paths['/onboarding/apply'], 'spec includes the money, lending and onboarding endpoints');
  ok(spec.body.components.securitySchemes.bearerAuth.scheme === 'bearer', 'spec declares JWT bearer auth');
  ok((await call('GET', '/docs')).status === 200, 'GET /docs serves the interactive Swagger UI');
  const clientJs = await fetch(BASE + '/ddsa-client.js').then(r => ({ s: r.status, t: r.headers.get('content-type'), b: '' }));
  ok(clientJs.s === 200 && /javascript/.test(clientJs.t || ''), 'GET /ddsa-client.js serves the client SDK as JS');
  const consolePage = await fetch(BASE + '/console').then(async r => ({ s: r.status, b: await r.text() }));
  ok(consolePage.s === 200 && consolePage.b.includes('DDSA Operations Console') && consolePage.b.includes('/ddsa-client.js'), 'GET /console serves the operations console wired to the client');

  console.log('\n# Per-programme configuration (self-service)');
  // stand up a new sector + programme with no code
  await call('POST', '/sectors', ops, { code: 'logistics', name: 'Logistics', default_model: 'PRPM' });
  const badSplit = await call('POST', '/programmes', ops, {
    programme_id: 'LOG-DEMO-001', name: 'Logistics Pilot', sector: 'logistics', processing_model: 'PRPM',
    unit_amount: 1000, split_agent: 0.6, split_ambassador: 0.15, split_super_agent: 0.10, split_ddsa: 0.15, split_gam_pool: 0.10,
  });
  ok(badSplit.status === 400 && badSplit.body.code === 'BAD_SPLIT', 'a commission split that does not sum to 1.0 is rejected (BAD_SPLIT)');
  const prog = await call('POST', '/programmes', ops, {
    programme_id: 'LOG-DEMO-001', name: 'Logistics Pilot', sector: 'logistics', processing_model: 'PRPM', unit_amount: 1000,
  });
  ok(prog.status === 201 && Number(prog.body.split_agent) === 0.5, 'programme created with the validated default split');
  const prev = await call('GET', '/programmes/LOG-DEMO-001/preview-split?unit=1000', ops);
  ok(Number(prev.body.breakdown.agent) === 500 && Number(prev.body.total) === 1000, 'preview-split shows the naira breakdown (agent 500 of 1000)');
  const patched = await call('PATCH', '/programmes/LOG-DEMO-001', ops, { unit_amount: 1200 });
  ok(Number(patched.body.unit_amount) === 1200, 'ops can update the rate (unit_amount 1200)');
  ok((await call('PATCH', '/programmes/LOG-DEMO-001', ops, { split_agent: 0.9 })).status === 400, 'a PATCH that breaks the split sum is rejected');
  // lifecycle: deactivate blocks new work, reactivate restores it
  await call('POST', '/programmes/LOG-DEMO-001/deactivate', ops);
  ok((await call('POST', '/programmes/LOG-DEMO-001/tasks', ops, { title: 'Delivery' })).status === 409, 'no tasks can be created on a deactivated programme (409 PROGRAMME_INACTIVE)');
  ok((await call('POST', '/agent/farmers', agent, { full_name: 'X', programme_id: 'LOG-DEMO-001' })).status === 409, 'no enrolment on a deactivated programme');
  await call('POST', '/programmes/LOG-DEMO-001/activate', ops);
  ok((await call('POST', '/programmes/LOG-DEMO-001/tasks', ops, { title: 'Delivery', tier: 'Basic' })).status === 201, 'reactivating the programme lets work resume');

  console.log('\n# NDPA consent ledger');
  ok((await call('POST', '/consent/grant', agent, { subject_type: 'user', subject_id: agentId, purpose: 'marketing' })).status === 403, 'a non-DPO cannot record consent (RBAC)');
  const g = await call('POST', '/consent/grant', ops, { subject_type: 'user', subject_id: agentId, purpose: 'marketing', lawful_basis: 'consent', notice_version: 'v1' });
  ok(g.status === 201 && g.body.action === 'GRANTED', 'DPO grants consent (marketing)');
  let cst = await call('GET', `/consent/user/${agentId}`, ops);
  ok(cst.body.find(p => p.purpose === 'marketing').status === 'active', 'consent state shows marketing active');
  ok((await call('GET', '/consent/me', agent)).body.some(p => p.purpose === 'marketing'), 'the subject can read their own consent via /consent/me');
  await call('POST', '/consent/withdraw', ops, { subject_type: 'user', subject_id: agentId, purpose: 'marketing' });
  cst = await call('GET', `/consent/user/${agentId}`, ops);
  ok(cst.body.find(p => p.purpose === 'marketing').status === 'withdrawn', 'after withdrawal the state flips to withdrawn');
  ok((await call('GET', `/consent/user/${agentId}/history`, ops)).body.length === 2, 'the ledger keeps both events (grant + withdrawal), append-only');

  console.log('\n# NDPA data-subject rights (DSAR + erasure)');
  const exp = await call('GET', `/privacy/subjects/${agentId}/export`, ops);
  ok(exp.status === 200 && exp.body.subject.full_name && exp.body.subject.nuban, 'DPO export returns the subject PII (name + bank) to the authorised requester');
  ok(Array.isArray(exp.body.notifications) && exp.body.wallet && Array.isArray(exp.body.earnings_agent), 'export bundles wallet, earnings and notifications');
  ok((await call('GET', `/privacy/subjects/${agentId}/export`, agent)).status === 403, 'a non-DPO cannot export another subject (RBAC)');
  const commBefore = exp.body.earnings_agent.length;
  const er = await call('POST', `/privacy/subjects/${agentId}/erase`, ops, { reason: 'subject request' });
  ok(er.body.erased === true && er.body.retained_for_legal_basis.commission_rows === commBefore, 'erasure anonymises identity but RETAINS financial records (legal basis)');
  const after = await call('GET', `/privacy/subjects/${agentId}/export`, ops);
  ok(after.body.subject.full_name === '[erased]' && after.body.subject.nuban === null && after.body.subject.bvn === null, 'after erasure: name/bank/BVN are gone');
  ok(after.body.subject.status === 'disabled' && after.body.wallet, 'after erasure: account disabled, wallet (financial) still present');
  ok((await call('POST', `/privacy/subjects/${agentId}/erase`, ops, {})).body.already_erased === true, 'erasure is idempotent');
  ok((await call('GET', `/consent/user/${agentId}/history`, ops)).body.some(e => e.purpose === 'platform_processing' && e.action === 'WITHDRAWN'), 'erasure recorded a consent withdrawal in the ledger');

  console.log('\n# Audit-trail query (accountability)');
  const al = await call('GET', '/audit', ops);
  ok(al.body.total > 0 && Array.isArray(al.body.entries) && al.body.entries[0].actor_login, 'audit trail lists entries with the acting user');
  const execLog = await call('GET', '/audit?action=settlement.execute', ops);
  ok(execLog.body.entries.every(e => e.action === 'settlement.execute') && execLog.body.total > 0, 'filter by action returns only settlement.execute');
  ok((await call('GET', '/audit?action_prefix=privacy.', ops)).body.entries.some(e => e.action === 'privacy.erase'), 'prefix filter surfaces privacy.* (DSAR + erasure)');
  const actions = await call('GET', '/audit/actions', ops);
  ok(actions.body.some(a => a.action === 'consent.grant') && actions.body.some(a => a.action === 'payout.execute'), 'actions summary covers consent and payout events');
  ok((await call('GET', '/audit', agent)).status === 403, 'a non-DPO cannot read the audit trail (RBAC)');

  console.log('\n# Security: login throttle + headers');
  // security headers present (helmet)
  const hres = await fetch(BASE + '/health');
  ok(!!hres.headers.get('x-content-type-options'), 'security headers present (helmet: X-Content-Type-Options)');
  // a legitimate login is never throttled
  ok((await call('POST', '/auth/login', null, { login: 'ops.admin', password: 'passwordpassword' })).status === 200, 'a valid login succeeds (not throttled)');
  // hammer a bogus account with wrong passwords until locked out
  const MAX = Number(process.env.AUTH_MAX_FAILURES) || 10;
  let last = 0;
  for (let i = 0; i < MAX + 1; i++) last = (await call('POST', '/auth/login', null, { login: 'bruteforce.target', password: 'wrong' })).status;
  ok(last === 429, `after ${MAX} failed attempts the account is locked (429)`);
  // a different account is unaffected by that lockout
  ok((await call('POST', '/auth/login', null, { login: 'agric.teamlead', password: 'passwordpassword' })).status === 200, 'the throttle is per-identifier — another user still logs in');

  console.log('\n# Idempotency (money-moving POSTs)');
  const mkBatch = (idemKey) => fetch(BASE + '/payouts/batches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ops, ...(idemKey ? { 'Idempotency-Key': idemKey } : {}) },
    body: JSON.stringify({ kind: 'agent_payout' }),
  });
  const idemKey = 'idem-' + Date.now();
  const r1 = await mkBatch(idemKey); const j1 = await r1.json();
  const r2 = await mkBatch(idemKey); const j2 = await r2.json();
  ok(j2.id === j1.id, 'same Idempotency-Key replays the same batch (no duplicate side effect)');
  ok(r2.headers.get('idempotent-replay') === 'true', 'the replay is flagged with Idempotent-Replay');
  const r3 = await mkBatch(null); const j3 = await r3.json();
  ok(j3.id !== j1.id, 'a request without the key creates a new batch (proves the key, not state, caused the replay)');

  console.log('\n# Observability (health, readiness, correlation id)');
  const live = await fetch(BASE + '/health'); const liveB = await live.json();
  ok(live.status === 200 && liveB.ok === true, '/health reports liveness');
  const ready = await fetch(BASE + '/ready'); const readyB = await ready.json();
  ok(ready.status === 200 && readyB.ready === true && readyB.db === 'up', '/ready confirms the database is reachable');
  ok(!!ready.headers.get('x-request-id'), 'every response carries an X-Request-Id correlation header');
  // a supplied request id is echoed back, and surfaces in error bodies for tracing
  const traced = await fetch(BASE + '/programmes/NON_EXISTENT', { headers: { Authorization: 'Bearer ' + ops, 'X-Request-Id': 'trace-123' } });
  const tracedB = await traced.json();
  ok(traced.headers.get('x-request-id') === 'trace-123' && tracedB.request_id === 'trace-123', 'an inbound X-Request-Id is echoed and included in the error body for correlation');

  console.log('\n# Pagination (bounded list endpoints)');
  const pg = (qs) => fetch(BASE + '/payouts/batches' + qs, { headers: { Authorization: 'Bearer ' + ops } });
  const full = await pg(''); const fullB = await full.json();
  const totalHdr = Number(full.headers.get('x-total-count'));
  ok(totalHdr >= fullB.length && totalHdr > 2, `X-Total-Count header reports the full count (${totalHdr})`);
  const pgA = await pg('?limit=2&offset=0'); const pgAB = await pgA.json();
  ok(Array.isArray(pgAB) && pgAB.length === 2 && pgA.headers.get('x-limit') === '2', 'limit caps the page to 2 (still a plain array)');
  const pgB = await pg('?limit=2&offset=2'); const pgBB = await pgB.json();
  ok(pgBB.length > 0 && pgBB[0].id !== pgAB[0].id, 'offset returns a different page');
  ok(Number(pgA.headers.get('x-total-count')) === totalHdr, 'total count is stable across pages');
  // the pattern is applied across the high-volume endpoints
  const hdr = async (path) => (await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + ops } })).headers.get('x-total-count');
  const covered = [];
  for (const p of ['/ops/work', '/partners', '/payouts/batches']) if ((await hdr(p)) != null) covered.push(p);
  ok(covered.length === 3, 'X-Total-Count is present across the high-volume list endpoints (' + covered.length + '/3)');

  console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
})();
