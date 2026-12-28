// Generates docs/openapi.json and docs/ddsa.postman_collection.json by
// introspecting the real Express routers — so the spec always matches the code.
// Run: npm run docs
const fs = require('fs');
const path = require('path');

// Mount table (kept in step with src/app.js) -> [prefix, file, tag].
const MOUNTS = [
  ['/auth', 'auth.routes', 'Auth'],
  ['/onboarding', 'onboarding.routes', 'Onboarding & KYC'],
  ['/agent', 'farmers.routes', 'Agent / EBPM'],
  ['/tasks', 'tasks.routes', 'Tasks / PRPM'],
  ['/review', 'review.routes', 'Review chain'],
  ['/ops', 'operations.routes', 'Operations / settlement'],
  ['/programmes', 'programmes.routes', 'Programmes / CSPE'],
  ['/sectors', 'sectors.routes', 'Catalogue'],
  ['/products', 'products.routes', 'Catalogue'],
  ['/kyc', 'kyc.routes', 'KYC'],
  ['/network', 'network.routes', 'Network / overrides'],
  ['/lending', 'lending.routes', 'Lending & collections'],
  ['/partners', 'partners.routes', 'Partners'],
  ['/partner', 'partner.routes', 'Sponsor bank'],
  ['/offtake', 'offtake.routes', 'Offtaker'],
  ['/risk', 'risk.routes', 'Risk & compliance'],
  ['/escrow', 'escrow.routes', 'Escrow & reconciliation'],
  ['/tax', 'tax.routes', 'Withholding tax'],
  ['/payouts', 'payouts.routes', 'Payouts & remittance'],
  ['/reports', 'reports.routes', 'Statements & reporting'],
  ['/notifications', 'notifications.routes', 'Notifications'],
];

// A few example request bodies so the spec and Postman are runnable out of the box.
const BODIES = {
  'POST /auth/login': { login: 'ops.admin', password: 'passwordpassword' },
  'POST /agent/farmers': { full_name: 'Jane Farmer', programme_id: 'AGRIC-DEMO-001', bvn: '22222222222', nin: '11111111111' },
  'POST /onboarding/apply': { login: 'recruit1', full_name: 'Recruit One', role: 'agent', programme_id: 'AGRIC-DEMO-001', territory: 'LGA-001', kyc_tier: 'silver', bvn: '22200000000', nin: '11100000000' },
  'POST /onboarding/{id}/documents': { document: 'NIN Slip', reference: 'ref://nin' },
  'POST /tax/profiles': { user_id: '<uuid>', tin: '12345678-0001', kind: 'individual', wht_rate: 0.05 },
  'POST /payouts/batches': { kind: 'agent_payout', provider: 'cashless' },
  'POST /payouts/payees/{userId}/account': { bank_code: '214', nuban: '0123456789' },
  'POST /lending/applications': { farmer_id: '<uuid>', product_id: '<uuid>', amount: 50000 },
  'POST /lending/loans/{id}/repay': { amount: 5000, reference: 'RPY-1' },
  'POST /risk/rules': { name: 'Large amount review', threshold: 1000000, severity: 'review' },
  'POST /partners': { name: 'Ecobank', kind: 'sponsor_bank', programme_id: 'AGRIC-DEMO-001', status: 'planned' },
};

function collectRoutes() {
  const routes = [];
  for (const [prefix, file, tag] of MOUNTS) {
    let router;
    try { router = require(path.join(__dirname, '..', 'src', 'routes', file)); }
    catch (e) { console.error(`skip ${file}: ${e.message}`); continue; }
    const stack = (router && router.stack) || [];
    for (const layer of stack) {
      if (!layer.route) continue;
      const rawPath = layer.route.path === '/' ? '' : layer.route.path;
      const full = (prefix + rawPath) || '/';
      for (const method of Object.keys(layer.route.methods)) {
        if (method === '_all') continue;
        routes.push({ method: method.toUpperCase(), path: full, tag });
      }
    }
  }
  // stable order: by tag then path then method
  routes.sort((a, b) => (a.tag + a.path + a.method).localeCompare(b.tag + b.path + b.method));
  return routes;
}

const toOpenApiPath = (p) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
const pathParams = (p) => (p.match(/\{([A-Za-z0-9_]+)\}/g) || []).map((s) => s.slice(1, -1));

function buildOpenApi(routes) {
  const paths = {};
  const tags = {};
  for (const r of routes) {
    const oaPath = toOpenApiPath(r.path);
    tags[r.tag] = true;
    paths[oaPath] = paths[oaPath] || {};
    const params = pathParams(oaPath).map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
    const op = {
      tags: [r.tag],
      summary: `${r.method} ${oaPath}`,
      security: r.path === '/auth/login' ? [] : [{ bearerAuth: [] }],
      responses: { '200': { description: 'OK' }, '4XX': { description: 'Error (see code/message)' } },
    };
    if (params.length) op.parameters = params;
    const body = BODIES[`${r.method} ${oaPath}`];
    if (body) {
      op.requestBody = { content: { 'application/json': { example: body } } };
    } else if (['POST', 'PUT', 'PATCH'].includes(r.method)) {
      op.requestBody = { content: { 'application/json': { schema: { type: 'object' } } } };
    }
    paths[oaPath][r.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'DDSA Backend API',
      version: require('../package.json').version,
      description: 'Direct Digital Sales Agent (DDSA / DDSAL) platform API — D-Degree Digital Hub. Confidential.',
    },
    servers: [{ url: 'http://localhost:4000', description: 'Local dev' }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
    security: [{ bearerAuth: [] }],
    tags: Object.keys(tags).sort().map((name) => ({ name })),
    paths,
  };
}

function buildPostman(routes) {
  const byTag = {};
  for (const r of routes) (byTag[r.tag] = byTag[r.tag] || []).push(r);
  const items = Object.keys(byTag).sort().map((tag) => ({
    name: tag,
    item: byTag[tag].map((r) => {
      const segs = r.path.split('/').filter(Boolean);
      const body = BODIES[`${r.method} ${toOpenApiPath(r.path)}`];
      const req = {
        name: `${r.method} ${r.path}`,
        request: {
          method: r.method,
          header: [{ key: 'Content-Type', value: 'application/json' }],
          ...(r.path === '/auth/login' ? {} : { auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] } }),
          url: { raw: '{{baseUrl}}/' + segs.join('/'), host: ['{{baseUrl}}'], path: segs },
          ...(body ? { body: { mode: 'raw', raw: JSON.stringify(body, null, 2) } } : {}),
        },
      };
      return req;
    }),
  }));
  return {
    info: { name: 'DDSA Backend', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4000' },
      { key: 'token', value: '' },
    ],
    item: items,
  };
}

const routes = collectRoutes();
const outDir = path.join(__dirname, '..', 'docs');
fs.mkdirSync(outDir, { recursive: true });
const openapi = buildOpenApi(routes);
fs.writeFileSync(path.join(outDir, 'openapi.json'), JSON.stringify(openapi, null, 2));
fs.writeFileSync(path.join(outDir, 'ddsa.postman_collection.json'), JSON.stringify(buildPostman(routes), null, 2));
console.log(`openapi: ${routes.length} operations across ${Object.keys(openapi.paths).length} paths, ${openapi.tags.length} tags`);
