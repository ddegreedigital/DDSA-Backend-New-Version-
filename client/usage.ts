// Type-check sample for ddsa-client.d.ts (compiled with `tsc --strict`, not shipped at runtime).
// Demonstrates the typed client the frontend devs will use.
import { DDSAClient, DDSAError, PayoutBatch, EarnerStatement } from './ddsa-client';

async function demo(): Promise<void> {
  const api = new DDSAClient({ baseUrl: 'http://localhost:4000' });

  const { token, user } = await api.login('ops.admin', 'passwordpassword');
  if (user) console.log(user.role.toUpperCase()); // user.role is a typed Role
  api.setToken(token);

  const progs = await api.programmes.list(true);
  const first: string = progs[0].programme_id;         // typed Programme[]
  const preview = await api.programmes.previewSplit(first, 1000);
  const agentShare: number = preview.breakdown.agent;

  const batch: PayoutBatch = await api.payouts.createBatch('agent_payout', 'cashless');
  try {
    await api.payouts.execute(batch.id);
  } catch (e) {
    if (e instanceof DDSAError && e.status === 409) {
      console.warn('gated:', e.code); // e.code is string | undefined
    }
  }

  const stmt: EarnerStatement = await api.reports.myStatement();
  const net: number = stmt.net_earned;
  console.log(agentShare, net);

  const result = await api.onboarding.approve('app-id');
  console.log(result.temp_password); // typed one-time password
}

demo();
