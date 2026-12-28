// Type definitions for the DDSA API client (ddsa-client.js).
// Resolved automatically by TypeScript alongside the .js file.

export interface DDSAClientOptions {
  baseUrl?: string;
  token?: string | null;
  /** Supply a fetch implementation on runtimes without a global fetch. */
  fetch?: typeof fetch;
}

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
}

/** Thrown on any non-2xx response. */
export declare class DDSAError extends Error {
  readonly name: 'DDSAError';
  readonly status: number;
  /** Backend machine code, e.g. 'FRAUD_HOLD', 'BAD_SPLIT', 'KYC_INCOMPLETE'. */
  readonly code?: string;
  readonly body: unknown;
  constructor(status: number, body: unknown);
}

// --- Common shapes (partial; extra fields are allowed) ---------------------
export type Role =
  | 'agent' | 'team_lead' | 'group_lead' | 'ops_admin'
  | 'sponsor_bank' | 'offtaker' | 'ambassador' | 'super_agent';

export type ProcessingModel = 'PRPM' | 'EBPM' | 'CSPE';
export type PayoutKind = 'agent_payout' | 'wht_remittance' | 'gam_pool';
export type PayoutProvider = 'cashless' | 'fcmb';
export type BatchStatus = 'DRAFT' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'PARTIAL';

export interface LoginResponse { token: string; user?: { id: string; login: string; role: Role } }
export interface Wallet { balance_accrued: number | string; balance_reserved: number | string; balance_available: number | string }
export interface Programme {
  programme_id: string; name?: string; sector?: string; processing_model: ProcessingModel;
  unit_amount: number | string; active: boolean;
  split_agent: number | string; split_ambassador: number | string; split_super_agent: number | string;
  split_ddsa: number | string; split_gam_pool: number | string;
}
export interface SplitPreview { unit_amount: number; breakdown: Record<string, number>; total: number }
export interface PayoutBatch {
  id: string; kind: PayoutKind; provider: PayoutProvider; status: BatchStatus; total_amount: number | string;
  items?: Array<{ user_id: string | null; payee?: string; amount: number | string; status?: string; provider_ref?: string; failure_reason?: string }>;
}
export interface EarnerStatement {
  activations: number; agent_earnings: number; override_income: number; gross_earned: number;
  wht_withheld: number; net_earned: number; paid_out: number; wallet: { accrued: number; reserved: number; available: number };
}
export interface PlatformSummary {
  realised_activations: number; gross_collected: number; agent_payouts_executed: number;
  wht: { withheld: number; remitted: number; outstanding: number }; pending_in_wallets: number;
}
export interface LoanStatement {
  loan_id: string; status: 'ACTIVE' | 'REPAID' | 'DEFAULTED'; principal: number; total_due: number;
  total_paid: number; outstanding: number; arrears: number; next_due: string | null; in_arrears: boolean;
  installments: Array<{ seq: number; due_date: string; amount: number; paid_amount: number; paid: boolean; remaining: number; overdue: boolean }>;
}
export interface NotificationItem { id: string; type: string; title: string; body?: string; data?: unknown; read: boolean; created_at: string }

type Json = any;

export declare class DDSAClient {
  baseUrl: string;
  token: string | null;
  constructor(options?: DDSAClientOptions);
  setToken(token: string | null): this;

  request(method: string, path: string, opts?: RequestOptions): Promise<Json>;
  get(path: string, opts?: RequestOptions): Promise<Json>;
  post(path: string, body?: unknown, opts?: RequestOptions): Promise<Json>;
  patch(path: string, body?: unknown, opts?: RequestOptions): Promise<Json>;

  /** Logs in and stores the JWT on the client. */
  login(login: string, password: string): Promise<LoginResponse>;

  programmes: {
    list(active?: boolean): Promise<Programme[]>;
    get(id: string): Promise<Programme>;
    upsert(prog: Partial<Programme> & { programme_id: string; processing_model: ProcessingModel }): Promise<Programme>;
    update(id: string, patch: Partial<Programme>): Promise<Programme>;
    previewSplit(id: string, unit?: number): Promise<SplitPreview>;
    activate(id: string): Promise<Programme>;
    deactivate(id: string): Promise<Programme>;
    createTask(id: string, task: Json): Promise<Json>;
  };
  sectors: { list(): Promise<Json[]>; create(sector: Json): Promise<Json> };
  products: { list(): Promise<Json[]>; create(product: Json): Promise<Json> };
  kyc: { matrix(): Promise<Json> };

  agent: {
    enrolFarmer(farmer: { full_name: string; programme_id: string; bvn?: string; nin?: string; [k: string]: unknown }): Promise<Json>;
    farmers(): Promise<Json[]>;
    setEop(id: string, eop: Json): Promise<Json>;
    submitFarmer(id: string): Promise<Json>;
    prepareEarnings(id: string): Promise<Json>;
    wallet(): Promise<Wallet>;
    mat(): Promise<Json>;
  };
  tasks: {
    list(): Promise<Json[]>;
    claim(id: string): Promise<Json>;
    submit(id: string, details: Json): Promise<Json>;
    verify(id: string): Promise<Json>;
  };
  review: { queue(): Promise<Json[]>; verify(farmerId: string): Promise<Json>; approve(farmerId: string): Promise<Json> };
  ops: {
    dashboard(): Promise<Json>;
    work(): Promise<Json[]>;
    allocate(journalId: string): Promise<Json>;
    reserve(journalId: string): Promise<Json>;
    confirmCollection(journalId: string, reference?: string): Promise<Json>;
    execute(journalId: string): Promise<Json>;
  };
  network: { wallet(): Promise<{ wallet: Wallet & { user_id: string }; overrides: Json[] }>; downline(): Promise<Json[]> };
  partners: { list(programme?: string): Promise<Json[]>; create(partner: Json): Promise<Json> };
  risk: {
    rules(): Promise<Json[]>;
    addRule(rule: Json): Promise<Json>;
    setRuleActive(id: string, active: boolean): Promise<Json>;
    evaluate(amount: number): Promise<Json>;
    flags(): Promise<Json[]>;
  };
  escrow: {
    accounts(): Promise<Json[]>;
    entries(programme: string): Promise<Json[]>;
    reconcile(programme: string): Promise<{ collected: number; disbursed: number; balance: number; balanced: boolean; break_amount: number }>;
    adjust(programme: string, amount: number, note?: string): Promise<Json>;
  };
  tax: {
    me(): Promise<{ profile: Json; total_wht: number; total_net: number }>;
    profiles(): Promise<Json[]>;
    setProfile(profile: { user_id: string; tin?: string; kind?: 'individual' | 'corporate'; wht_rate: number; exempt?: boolean }): Promise<Json>;
    withholdings(user_id?: string): Promise<{ total_wht: number; entries: Json[] }>;
  };
  payouts: {
    batches(): Promise<PayoutBatch[]>;
    batch(id: string): Promise<PayoutBatch>;
    createBatch(kind: PayoutKind, provider?: PayoutProvider): Promise<PayoutBatch>;
    approve(id: string): Promise<PayoutBatch>;
    reject(id: string): Promise<PayoutBatch>;
    execute(id: string): Promise<PayoutBatch>;
    setPayeeAccount(userId: string, bank_code: string, nuban: string): Promise<Json>;
  };
  lending: {
    products(): Promise<Json[]>;
    apply(application: Json): Promise<Json>;
    approveApplication(id: string): Promise<Json>;
    approveEop(eopId: string): Promise<Json>;
    disburse(id: string): Promise<Json>;
    loans(): Promise<Json[]>;
    statement(id: string): Promise<LoanStatement>;
    repay(id: string, amount: number, reference?: string): Promise<{ allocation: Json[]; payment: number; outstanding: number; status: string }>;
    markDefault(id: string): Promise<LoanStatement>;
    portfolio(): Promise<Json>;
  };
  reports: {
    myStatement(): Promise<EarnerStatement>;
    statement(userId: string): Promise<EarnerStatement>;
    programme(id: string): Promise<Json>;
    summary(): Promise<PlatformSummary>;
  };
  onboarding: {
    apply(application: { login: string; full_name: string; role: Role; kyc_tier: string; [k: string]: unknown }): Promise<Json>;
    list(status?: string): Promise<Json[]>;
    get(id: string): Promise<Json>;
    addDocument(id: string, document: string, reference?: string): Promise<Json>;
    verify(id: string): Promise<Json>;
    approve(id: string): Promise<{ status: string; temp_password: string; user: { id: string; login: string; role: Role } }>;
    reject(id: string): Promise<Json>;
  };
  notifications: {
    list(unread?: boolean): Promise<NotificationItem[]>;
    unreadCount(): Promise<{ unread: number }>;
    markRead(id: string): Promise<{ updated: number }>;
    markAllRead(): Promise<{ updated: number }>;
  };
  privacy: {
    export(userId: string): Promise<Json>;
    erase(userId: string, reason?: string): Promise<{ erased: boolean; already_erased: boolean; retained_for_legal_basis: Json }>;
  };
  consent: {
    me(): Promise<Array<{ purpose: string; status: 'active' | 'withdrawn'; lawful_basis: string }>>;
    grant(body: { subject_type: 'user' | 'farmer'; subject_id: string; purpose: string; lawful_basis?: string; shared_with?: string; retention?: string; notice_version?: string; note?: string }): Promise<Json>;
    withdraw(body: { subject_type: 'user' | 'farmer'; subject_id: string; purpose: string; note?: string }): Promise<Json>;
    state(subjectType: 'user' | 'farmer', subjectId: string): Promise<Array<{ purpose: string; status: 'active' | 'withdrawn' }>>;
    history(subjectType: 'user' | 'farmer', subjectId: string): Promise<Json[]>;
  };
  audit: {
    list(query?: { action?: string; action_prefix?: string; entity?: string; entity_id?: string; actor_id?: string; since?: string; until?: string; limit?: number; offset?: number }): Promise<{ total: number; limit: number; offset: number; count: number; entries: Json[] }>;
    actions(): Promise<Array<{ action: string; n: number; last_at: string }>>;
    entity(entity: string, id: string): Promise<Json[]>;
  };
  docs: { openapi(): Promise<Json> };
}

declare const _default: { DDSAClient: typeof DDSAClient; DDSAError: typeof DDSAError };
export default _default;
