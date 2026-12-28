// DDSA API client — isomorphic (browser + Node 18+), zero dependencies.
// Usage:
//   import { DDSAClient } from './ddsa-client.js';         // ESM / bundler
//   const { DDSAClient } = require('./ddsa-client.js');    // CommonJS
//   const api = new DDSAClient({ baseUrl: 'http://localhost:4000' });
//   await api.login('ops.admin', 'passwordpassword');      // stores the JWT
//   const dash = await api.ops.dashboard();
//
// Every method returns the parsed JSON body and throws DDSAError on a non-2xx
// response (err.status, err.code, err.message, err.body).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; // CommonJS
  else root.DDSA = api; // browser global
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  class DDSAError extends Error {
    constructor(status, body) {
      super((body && (body.message || body.error)) || `HTTP ${status}`);
      this.name = 'DDSAError';
      this.status = status;
      this.code = body && body.code;
      this.body = body;
    }
  }

  class DDSAClient {
    constructor({ baseUrl = 'http://localhost:4000', token = null, fetch: f } = {}) {
      this.baseUrl = baseUrl.replace(/\/$/, '');
      this.token = token;
      this._fetch = f || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
      if (!this._fetch) throw new Error('No fetch available; pass { fetch } (e.g. node-fetch) on older runtimes');
      this._bind();
    }

    setToken(t) { this.token = t; return this; }

    async request(method, path, { body, query } = {}) {
      let url = this.baseUrl + path;
      if (query) {
        const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null)).toString();
        if (qs) url += '?' + qs;
      }
      const headers = { 'Content-Type': 'application/json' };
      if (this.token) headers.Authorization = 'Bearer ' + this.token;
      const res = await this._fetch(url, { method, headers, body: body != null ? JSON.stringify(body) : undefined });
      let parsed = null;
      const text = await res.text();
      if (text) { try { parsed = JSON.parse(text); } catch { parsed = text; } }
      if (!res.ok) throw new DDSAError(res.status, parsed);
      return parsed;
    }

    get(p, o) { return this.request('GET', p, o); }
    post(p, body, o) { return this.request('POST', p, { ...o, body }); }
    patch(p, body, o) { return this.request('PATCH', p, { ...o, body }); }

    // Auth — stores the token on success.
    async login(login, password) {
      const r = await this.post('/auth/login', { login, password });
      if (r && r.token) this.token = r.token;
      return r;
    }

    _bind() {
      const g = (p, o) => this.get(p, o);
      const p = (path, body, o) => this.post(path, body, o);
      const pa = (path, body, o) => this.patch(path, body, o);

      this.programmes = {
        list: (active) => g('/programmes', { query: { active } }),
        get: (id) => g(`/programmes/${id}`),
        upsert: (prog) => p('/programmes', prog),
        update: (id, patch) => pa(`/programmes/${id}`, patch),
        previewSplit: (id, unit) => g(`/programmes/${id}/preview-split`, { query: { unit } }),
        activate: (id) => p(`/programmes/${id}/activate`),
        deactivate: (id) => p(`/programmes/${id}/deactivate`),
        createTask: (id, task) => p(`/programmes/${id}/tasks`, task),
      };
      this.sectors = { list: () => g('/sectors'), create: (s) => p('/sectors', s) };
      this.products = { list: () => g('/products'), create: (pr) => p('/products', pr) };
      this.kyc = { matrix: () => g('/kyc/matrix') };

      this.agent = {
        enrolFarmer: (f) => p('/agent/farmers', f),
        farmers: () => g('/agent/farmers'),
        setEop: (id, eop) => p(`/agent/farmers/${id}/eop`, eop),
        submitFarmer: (id) => p(`/agent/farmers/${id}/submit`),
        prepareEarnings: (id) => p(`/agent/farmers/${id}/prepare-earnings`),
        wallet: () => g('/agent/wallet'),
        mat: () => g('/agent/mat'),
      };
      this.tasks = {
        list: () => g('/tasks'),
        claim: (id) => p(`/tasks/${id}/claim`),
        submit: (id, details) => p(`/tasks/${id}/submit`, { details }),
        verify: (id) => p(`/tasks/${id}/verify`),
      };
      this.review = {
        queue: () => g('/review/queue'),
        verify: (farmerId) => p(`/review/farmers/${farmerId}/verify`),
        approve: (farmerId) => p(`/review/farmers/${farmerId}/approve`),
      };
      this.ops = {
        dashboard: () => g('/ops/dashboard'),
        work: () => g('/ops/work'),
        allocate: (j) => p(`/ops/work/${j}/allocate`),
        reserve: (j) => p(`/ops/work/${j}/reserve`),
        confirmCollection: (j, reference) => p(`/ops/work/${j}/confirm-collection`, { reference }),
        execute: (j) => p(`/ops/work/${j}/execute`),
      };
      this.network = { wallet: () => g('/network/wallet'), downline: () => g('/network/downline') };
      this.partners = { list: (programme) => g('/partners', { query: { programme } }), create: (pt) => p('/partners', pt) };
      this.risk = {
        rules: () => g('/risk/rules'),
        addRule: (r) => p('/risk/rules', r),
        setRuleActive: (id, active) => p(`/risk/rules/${id}/active`, { active }),
        evaluate: (amount) => p('/risk/evaluate', { amount }),
        flags: () => g('/risk/flags'),
      };
      this.escrow = {
        accounts: () => g('/escrow'),
        entries: (programme) => g(`/escrow/${programme}/entries`),
        reconcile: (programme) => g(`/escrow/${programme}/reconcile`),
        adjust: (programme, amount, note) => p(`/escrow/${programme}/adjust`, { amount, note }),
      };
      this.tax = {
        me: () => g('/tax/me'),
        profiles: () => g('/tax/profiles'),
        setProfile: (prof) => p('/tax/profiles', prof),
        withholdings: (user_id) => g('/tax/withholdings', { query: { user_id } }),
      };
      this.payouts = {
        batches: () => g('/payouts/batches'),
        batch: (id) => g(`/payouts/batches/${id}`),
        createBatch: (kind, provider) => p('/payouts/batches', { kind, provider }),
        approve: (id) => p(`/payouts/batches/${id}/approve`),
        reject: (id) => p(`/payouts/batches/${id}/reject`),
        execute: (id) => p(`/payouts/batches/${id}/execute`),
        setPayeeAccount: (userId, bank_code, nuban) => p(`/payouts/payees/${userId}/account`, { bank_code, nuban }),
      };
      this.lending = {
        products: () => g('/lending/products'),
        apply: (a) => p('/lending/applications', a),
        approveApplication: (id) => p(`/lending/applications/${id}/approve`),
        approveEop: (eopId) => p(`/lending/eop/${eopId}/approve`),
        disburse: (id) => p(`/lending/applications/${id}/disburse`),
        loans: () => g('/lending/loans'),
        statement: (id) => g(`/lending/loans/${id}/statement`),
        repay: (id, amount, reference) => p(`/lending/loans/${id}/repay`, { amount, reference }),
        markDefault: (id) => p(`/lending/loans/${id}/default`),
        portfolio: () => g('/lending/collections/portfolio'),
      };
      this.reports = {
        myStatement: () => g('/reports/statement/me'),
        statement: (userId) => g(`/reports/statement/${userId}`),
        programme: (id) => g(`/reports/programme/${id}`),
        summary: () => g('/reports/summary'),
      };
      this.onboarding = {
        apply: (a) => p('/onboarding/apply', a),
        list: (status) => g('/onboarding', { query: { status } }),
        get: (id) => g(`/onboarding/${id}`),
        addDocument: (id, document, reference) => p(`/onboarding/${id}/documents`, { document, reference }),
        verify: (id) => p(`/onboarding/${id}/verify`),
        approve: (id) => p(`/onboarding/${id}/approve`),
        reject: (id) => p(`/onboarding/${id}/reject`),
      };
      this.notifications = {
        list: (unread) => g('/notifications', { query: { unread } }),
        unreadCount: () => g('/notifications/unread-count'),
        markRead: (id) => p(`/notifications/${id}/read`),
        markAllRead: () => p('/notifications/read-all'),
      };
      // NDPA / compliance
      this.privacy = {
        export: (userId) => g(`/privacy/subjects/${userId}/export`),
        erase: (userId, reason) => p(`/privacy/subjects/${userId}/erase`, { reason }),
      };
      this.consent = {
        me: () => g('/consent/me'),
        grant: (body) => p('/consent/grant', body),
        withdraw: (body) => p('/consent/withdraw', body),
        state: (subjectType, subjectId) => g(`/consent/${subjectType}/${subjectId}`),
        history: (subjectType, subjectId) => g(`/consent/${subjectType}/${subjectId}/history`),
      };
      this.audit = {
        list: (query) => g('/audit', { query }),
        actions: () => g('/audit/actions'),
        entity: (entity, id) => g(`/audit/entity/${entity}/${id}`),
      };
      this.docs = { openapi: () => g('/openapi.json') };
    }
  }

  return { DDSAClient, DDSAError };
});
