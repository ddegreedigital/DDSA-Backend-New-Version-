# DDSA API client

Zero-dependency, isomorphic JavaScript client for the DDSA backend. Works in the
browser and in Node 18+ (global `fetch`). One file: `ddsa-client.js`.

## Install

Copy `ddsa-client.js` into your frontend, or import it directly.

```js
// ESM / bundler (React, Vue, Vite, etc.)
import { DDSAClient, DDSAError } from './ddsa-client.js';

// CommonJS / Node
const { DDSAClient, DDSAError } = require('./ddsa-client.js');
```

## Quick start

```js
const api = new DDSAClient({ baseUrl: 'http://localhost:4000' });

await api.login('ops.admin', 'passwordpassword');   // stores the JWT on the client
const dashboard = await api.ops.dashboard();
const summary   = await api.reports.summary();

// Field agent flow
const agent = new DDSAClient({ baseUrl: api.baseUrl });
await agent.login('agent', 'passwordpassword');
const farmer = await agent.agent.enrolFarmer({ full_name: 'Jane Doe', programme_id: 'AGRIC-DEMO-001' });
await agent.agent.submitFarmer(farmer.id);
```

## Auth

`login()` captures the JWT and sends it as a Bearer token on every later call.
You can also construct with a token (`new DDSAClient({ token })`) or set it with
`api.setToken(t)` — useful when you persist it between page loads.

## Errors

Any non-2xx response throws `DDSAError` with `.status`, `.code` (the backend's
machine code, e.g. `FRAUD_HOLD`, `BAD_SPLIT`, `KYC_INCOMPLETE`), `.message` and
the raw `.body`.

```js
try {
  await api.payouts.execute(batchId);
} catch (e) {
  if (e instanceof DDSAError && e.status === 409) console.warn(e.code, e.message);
  else throw e;
}
```

## Method groups

`programmes`, `sectors`, `products`, `kyc`, `agent`, `tasks`, `review`, `ops`,
`network`, `partners`, `risk`, `escrow`, `tax`, `payouts`, `lending`, `reports`,
`onboarding`, `notifications`, `docs`.

Each maps 1:1 to the REST endpoints documented in the OpenAPI spec
(`GET /openapi.json`, interactive at `GET /docs`). For anything not wrapped, use
the low-level `api.get/post/patch(path, body)`.

## Older runtimes

On a runtime without global `fetch`, pass one in:

```js
const fetch = require('node-fetch');
const api = new DDSAClient({ baseUrl, fetch });
```
