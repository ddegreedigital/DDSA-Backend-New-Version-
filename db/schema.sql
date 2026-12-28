-- DDSA Agriculture — database schema
-- Ref: D-DEGREE/DDSA/2026/SBS-01 (section: Data model)
-- PostgreSQL 14+. Apply with:  psql "$DATABASE_URL" -f db/schema.sql
--
-- NOTE (NDPA): nin and bvn are PII. This schema stores them as text for the
-- skeleton; before any pilot they MUST be encrypted at rest (pgcrypto or app-
-- level envelope encryption) and masked to last-four in all non-owner reads.

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------------------------------------------------------------------------
-- Users & network
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  login         TEXT UNIQUE NOT NULL,
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN
                  ('agent','team_lead','group_lead','ops_admin','sponsor_bank','offtaker')),
  territory     TEXT,            -- e.g. LGA code; scopes field + review roles
  programme_id  TEXT,            -- scopes partner / offtaker
  upline_id     UUID REFERENCES users(id),  -- ambassador / super-agent (portals come later)
  password_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  bank_code     TEXT,            -- CBN bank code for disbursement (NIP)
  nuban         TEXT,            -- 10-digit account number for disbursement
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Upline shares with no real account yet are held here, keyed by upline role.
CREATE TABLE IF NOT EXISTS pending_upline_accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role          TEXT NOT NULL,   -- 'ambassador' | 'super_agent'
  reference     TEXT,            -- external id of the upline when known
  balance       NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Cooperatives / field roll-up (Team Lead -> Group Lead). Portals come later;
-- the columns exist now so nothing is retrofitted.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cooperatives (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  territory     TEXT,
  team_lead_id  UUID REFERENCES users(id),
  group_lead_id UUID REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lots (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cooperative_id UUID REFERENCES cooperatives(id),
  crop           TEXT,
  quantity_kg    NUMERIC(12,2),
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reserved','closed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Farmers, farms, EOP
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS farmers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id       UUID NOT NULL REFERENCES users(id),
  cooperative_id UUID REFERENCES cooperatives(id),
  programme_id   TEXT NOT NULL,
  full_name      TEXT NOT NULL,
  phone          TEXT,
  gender         TEXT,
  dob            DATE,
  state          TEXT,
  lga            TEXT,
  address        TEXT,
  nin            TEXT,            -- PII: encrypt before pilot
  bvn            TEXT,            -- PII: encrypt before pilot
  status         TEXT NOT NULL DEFAULT 'DRAFT'
                   CHECK (status IN ('DRAFT','SUBMITTED','VERIFIED','APPROVED','RETURNED')),
  verified_by    UUID REFERENCES users(id),
  approved_by    UUID REFERENCES users(id),
  earnings_prepared BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS farms (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id  UUID NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  latitude   NUMERIC(9,6),
  longitude  NUMERIC(9,6),
  size_ha    NUMERIC(8,2),
  crop       TEXT,
  season     TEXT
);

-- Economics of Production — versioned budget, an explicit eligibility gate.
CREATE TABLE IF NOT EXISTS eop (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id            UUID NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  programme_id         TEXT NOT NULL,
  version              INT NOT NULL DEFAULT 1,
  input_cost           NUMERIC(14,2) DEFAULT 0,
  labour_cost          NUMERIC(14,2) DEFAULT 0,
  land_prep_cost       NUMERIC(14,2) DEFAULT 0,
  logistics_cost       NUMERIC(14,2) DEFAULT 0,
  expected_yield_kg    NUMERIC(12,2),
  commodity_price      NUMERIC(14,2),
  gross_margin         NUMERIC(14,2),
  net_margin           NUMERIC(14,2),
  financing_required   NUMERIC(14,2),
  repayment_plan       TEXT,
  status               TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED')),
  approved_by          UUID REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Commission, wallet, settlement
-- ---------------------------------------------------------------------------
-- A programme is one sector offer driven by one processing model. The split
-- is config here (fractions summing to 1.0), so any programme can override it.
--   PRPM = Piece-Rate      (an agent completes priced tasks, paid per unit)
--   EBPM = Enterprise Batch (bulk enrol + roll-up, e.g. agriculture)
--   CSPE = Cross-Sector    (orchestrates PRPM/EBPM across sectors; see src/services/cspe.js)
CREATE TABLE IF NOT EXISTS programmes (
  programme_id   TEXT PRIMARY KEY,
  name           TEXT,
  sector         TEXT,            -- agriculture, banking, insurance, health, ...
  processing_model TEXT NOT NULL DEFAULT 'EBPM'
                   CHECK (processing_model IN ('PRPM','EBPM','CSPE')),
  unit_amount    NUMERIC(14,2) NOT NULL DEFAULT 450,
  split_agent       NUMERIC(5,4) NOT NULL DEFAULT 0.5000,
  split_ambassador  NUMERIC(5,4) NOT NULL DEFAULT 0.1500,
  split_super_agent NUMERIC(5,4) NOT NULL DEFAULT 0.1000,
  split_ddsa        NUMERIC(5,4) NOT NULL DEFAULT 0.1500,
  split_gam_pool    NUMERIC(5,4) NOT NULL DEFAULT 0.1000,
  cashless          BOOLEAN NOT NULL DEFAULT true
);

-- PRPM work: a priced task an agent claims and completes (the piece-rate unit).
CREATE TABLE IF NOT EXISTS tasks (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id   TEXT NOT NULL REFERENCES programmes(programme_id),
  title          TEXT NOT NULL,
  tier           TEXT NOT NULL DEFAULT 'Basic' CHECK (tier IN ('Basic','Premium','Ultimate')),
  customer_ref   TEXT,            -- the MyMarketPlace customer/order this serves
  status         TEXT NOT NULL DEFAULT 'OPEN'
                   CHECK (status IN ('OPEN','CLAIMED','SUBMITTED','VERIFIED','SETTLED')),
  agent_id       UUID REFERENCES users(id),
  verified_by    UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tasks_programme ON tasks(programme_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status    ON tasks(status);

-- One ledger row per settleable activation, from ANY model (a verified farmer
-- in EBPM, a verified task in PRPM). source_type/source_id say which.
CREATE TABLE IF NOT EXISTS commission_ledger (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id       UUID NOT NULL REFERENCES users(id),
  source_type    TEXT NOT NULL CHECK (source_type IN ('farmer','task')),
  source_id      UUID NOT NULL,
  farmer_id      UUID REFERENCES farmers(id),
  programme_id   TEXT NOT NULL,
  gross_amount   NUMERIC(14,2) NOT NULL,
  agent_share       NUMERIC(14,2) NOT NULL,
  ambassador_share  NUMERIC(14,2) NOT NULL,
  super_agent_share NUMERIC(14,2) NOT NULL,
  ddsa_share        NUMERIC(14,2) NOT NULL,
  gam_pool_share    NUMERIC(14,2) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wallets (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID UNIQUE NOT NULL REFERENCES users(id),
  balance_accrued   NUMERIC(14,2) NOT NULL DEFAULT 0,  -- earned, not yet paid
  balance_reserved  NUMERIC(14,2) NOT NULL DEFAULT 0,  -- swept into a payout batch, awaiting execution
  balance_available NUMERIC(14,2) NOT NULL DEFAULT 0,  -- paid out (real money, or the cashless 'paid' ledger)
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per activation moving through the settlement pipeline, from any model.
CREATE TABLE IF NOT EXISTS settlement_journal (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id         UUID NOT NULL REFERENCES users(id),
  programme_id     TEXT NOT NULL,
  source_type      TEXT NOT NULL CHECK (source_type IN ('farmer','task')),
  source_id        UUID NOT NULL,
  farmer_id        UUID REFERENCES farmers(id),
  ledger_id        UUID REFERENCES commission_ledger(id),
  stage            TEXT NOT NULL DEFAULT 'PROCESSING'
                     CHECK (stage IN ('PROCESSING','ALLOCATED','RESERVED',
                                      'COLLECTION_CONFIRMED','EXECUTED','WALLET')),
  settlement_ref   TEXT,
  collection_ref   TEXT,
  collection_acct  TEXT,
  clearing_acct    TEXT,
  finance_journal  TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Consent (NDPA) and append-only audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS consents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id    UUID NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  purpose      TEXT NOT NULL,
  shared_with  TEXT,            -- e.g. 'FCMB'
  retention    TEXT,
  given_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only consent ledger (NDPA lawful basis). Covers every data subject
-- (a user or a farmer); each grant or withdrawal is a new immutable row, so the
-- ledger is itself the evidence. Current state per (subject, purpose) = latest row.
CREATE TABLE IF NOT EXISTS consent_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type   TEXT NOT NULL CHECK (subject_type IN ('user','farmer')),
  subject_id     UUID NOT NULL,
  purpose        TEXT NOT NULL,
  lawful_basis   TEXT NOT NULL DEFAULT 'consent'
                   CHECK (lawful_basis IN ('consent','contract','legal_obligation','vital_interest','public_interest','legitimate_interest')),
  shared_with    TEXT,
  retention      TEXT,
  notice_version TEXT,
  action         TEXT NOT NULL CHECK (action IN ('GRANTED','WITHDRAWN')),
  actor_id       UUID REFERENCES users(id),
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_consent_subject ON consent_events(subject_type, subject_id, purpose, created_at DESC);

-- Idempotency store for money-moving POSTs. A client that sends an
-- Idempotency-Key header gets exactly-once semantics: the first request runs and
-- its response is stored; a replay with the same key returns the stored response
-- without re-executing. Scoped per (key, user, path).
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key           TEXT NOT NULL,
  user_id       UUID,
  path          TEXT NOT NULL,
  method        TEXT NOT NULL,
  status_code   INT,
  response_body JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key, user_id, path)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id),
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  detail      JSONB,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Multi-sector: a sector is a catalog entry; a programme belongs to a sector
-- and runs one processing model. New sectors are CONFIGURED here, not coded.
-- Sector-specific capture fields live in programmes.field_schema (JSON), and
-- the captured values in tasks.details (JSON) — so one engine serves every
-- sector without a new table per vertical.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sectors (
  code          TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  default_model TEXT NOT NULL DEFAULT 'PRPM' CHECK (default_model IN ('PRPM','EBPM','CSPE'))
);

ALTER TABLE programmes ADD COLUMN IF NOT EXISTS field_schema JSONB;  -- capture fields for this sector
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;  -- ops can retire a programme
ALTER TABLE tasks      ADD COLUMN IF NOT EXISTS details JSONB;       -- captured values for a task

-- Programme economics, as the Agent Hub's PROG_ECON defines them: a rate per
-- unit, the unit's name, the Minimum Assigned Target, Turnaround Time and the
-- KPI-boost multiplier. 'rate' supersedes unit_amount for the gross when set.
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS rate NUMERIC(14,2);
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS unit_label TEXT;         -- 'member','farmer','account',...
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS mat INT;                 -- minimum assigned target (count)
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS tat TEXT;                -- turnaround time, e.g. '48h'
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS kpi_multiplier TEXT;     -- e.g. '2x'

-- Agent sub-type + capabilities (AGENT_TYPES): Field/Desk/..., canDoCICO, task types.
ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_type TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS capabilities JSONB;
-- Stable id from a legacy system, so a migration import is idempotent (re-runnable).
ALTER TABLE users ADD COLUMN IF NOT EXISTS legacy_id TEXT UNIQUE;
-- Identity docs carried by a migrated member (NDPA-sensitive; returned masked by the API).
ALTER TABLE users ADD COLUMN IF NOT EXISTS bvn TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nin TEXT;

-- ---------------------------------------------------------------------------
-- Sector x product catalogue (MMP_SECTOR_CATALOG): each sector's products,
-- each carrying its own capture schema. A PRPM task can target a product.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sector        TEXT NOT NULL REFERENCES sectors(code),
  name          TEXT NOT NULL,
  tier          TEXT NOT NULL DEFAULT 'Basic' CHECK (tier IN ('Basic','Premium','Ultimate')),
  field_schema  JSONB
);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES products(id);

-- ---------------------------------------------------------------------------
-- MAT cycle (MAT_CYCLE): one row per agent per month, jobs vs target + streak.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mat_cycles (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id   UUID NOT NULL REFERENCES users(id),
  cycle      TEXT NOT NULL,                 -- 'YYYY-MM'
  jobs       INT NOT NULL DEFAULT 0,
  target     INT NOT NULL DEFAULT 0,        -- the MAT for the cycle
  met        BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, cycle)
);

-- ---------------------------------------------------------------------------
-- KYC tiers + the document x tier matrix (KYC_TIER_MATRIX).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kyc_tiers (
  code  TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  rank  INT NOT NULL
);
CREATE TABLE IF NOT EXISTS kyc_requirements (
  id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document TEXT NOT NULL,
  tier     TEXT NOT NULL REFERENCES kyc_tiers(code),
  required BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (document, tier)
);

-- ---------------------------------------------------------------------------
-- Network tree + overrides (referral/override engine). Ambassadors and super-
-- agents are users above the agent; upline_id chains agent -> ambassador ->
-- super-agent. On settlement their shares pay to real wallets; only a missing
-- upline is held in pending_upline_accounts.
-- ---------------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('agent','team_lead','group_lead','ops_admin','sponsor_bank','offtaker','ambassador','super_agent'));

CREATE TABLE IF NOT EXISTS overrides (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_id UUID REFERENCES users(id),
  role           TEXT NOT NULL,            -- 'ambassador' | 'super_agent'
  from_agent_id  UUID REFERENCES users(id),
  ledger_id      UUID REFERENCES commission_ledger(id),
  amount         NUMERIC(14,2) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_overrides_beneficiary ON overrides(beneficiary_id);

-- ---------------------------------------------------------------------------
-- Lending (DAFI / AgroPass financing). A loan is underwritten on an APPROVED
-- EOP (the Economics of Production gate), then disbursed with a repayment
-- schedule. Disbursement is cashless until the FCMB adapter is wired.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loan_products (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  programme_id  TEXT REFERENCES programmes(programme_id),
  principal_max NUMERIC(14,2) NOT NULL,
  interest_rate NUMERIC(5,4) NOT NULL DEFAULT 0.10,   -- flat, over the tenor
  tenor_months  INT NOT NULL DEFAULT 6,
  provider      TEXT                                   -- sponsor bank
);

CREATE TABLE IF NOT EXISTS loan_applications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  farmer_id    UUID NOT NULL REFERENCES farmers(id),
  programme_id TEXT NOT NULL,
  product_id   UUID REFERENCES loan_products(id),
  amount       NUMERIC(14,2) NOT NULL,
  eop_id       UUID REFERENCES eop(id),
  status       TEXT NOT NULL DEFAULT 'APPLIED'
                 CHECK (status IN ('APPLIED','APPROVED','DECLINED','DISBURSED')),
  approved_by  UUID REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loans (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID REFERENCES loan_applications(id),
  farmer_id      UUID REFERENCES farmers(id),
  principal      NUMERIC(14,2) NOT NULL,
  interest_rate  NUMERIC(5,4) NOT NULL,
  tenor_months   INT NOT NULL,
  total_due      NUMERIC(14,2) NOT NULL,
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REPAID','DEFAULTED')),
  disbursed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loan_repayments (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id   UUID NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  seq       INT NOT NULL,
  due_date  DATE NOT NULL,
  amount      NUMERIC(14,2) NOT NULL,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid        BOOLEAN NOT NULL DEFAULT false,
  paid_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_loan_apps_farmer ON loan_applications(farmer_id);
CREATE INDEX IF NOT EXISTS idx_repayments_loan  ON loan_repayments(loan_id);
CREATE TABLE IF NOT EXISTS loan_payments (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id    UUID NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  amount     NUMERIC(14,2) NOT NULL,
  reference  TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_loan_payments_loan ON loan_payments(loan_id);

-- ---------------------------------------------------------------------------
-- Partners under a programme. A programme can have MANY partners (sponsor
-- banks, insurers, offtakers, guarantors); FCMB is one sponsor bank under the
-- agric programme, the one kickstarting it, not the whole programme.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS partners (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'sponsor_bank'
                 CHECK (kind IN ('sponsor_bank','insurer','offtaker','guarantor','aggregator')),
  programme_id TEXT NOT NULL REFERENCES programmes(programme_id),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','planned','disabled')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_partners_programme ON partners(programme_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS partner_id UUID REFERENCES partners(id);

-- ---------------------------------------------------------------------------
-- Risk & compliance: fraud rules + flags, disputes, geo-fences. Settlement
-- evaluates the active rules and can hold a payout for review.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fraud_rules (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name      TEXT NOT NULL,
  kind      TEXT NOT NULL DEFAULT 'amount_over' CHECK (kind IN ('amount_over')),
  threshold NUMERIC(14,2) NOT NULL,
  severity  TEXT NOT NULL DEFAULT 'review' CHECK (severity IN ('review','block')),
  active    BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS fraud_flags (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id      UUID REFERENCES fraud_rules(id),
  subject_type TEXT,
  subject_id   TEXT,
  severity     TEXT NOT NULL,
  detail       TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS disputes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type TEXT,
  subject_id   TEXT,
  reason       TEXT,
  raised_by    UUID REFERENCES users(id),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','rejected')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS geo_fences (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name      TEXT NOT NULL,
  latitude  NUMERIC(9,6),
  longitude NUMERIC(9,6),
  radius_km NUMERIC(8,2),
  active    BOOLEAN NOT NULL DEFAULT true
);

-- ---------------------------------------------------------------------------
-- Escrow + reconciliation. Collected partner funds are credited to escrow at
-- confirm-collection and debited at execute; reconciliation checks the running
-- balance equals collected minus disbursed, and surfaces any bank break.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS escrow_accounts (
  programme_id TEXT PRIMARY KEY REFERENCES programmes(programme_id),
  balance      NUMERIC(14,2) NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS escrow_entries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id TEXT NOT NULL,
  journal_id   UUID,
  direction    TEXT NOT NULL CHECK (direction IN ('in','out','bank_adjust')),
  amount       NUMERIC(14,2) NOT NULL,
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_escrow_entries_prog ON escrow_entries(programme_id);

-- ---------------------------------------------------------------------------
-- Tax: each earner's profile (TIN, WHT rate, exempt), and a withholding record
-- per credit. Settlement credits wallets NET of tax and logs the withholding.
-- Default: no profile => no withholding. (AGENT/AMBASSADOR/CORPORATE tax.)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tax_profiles (
  user_id  UUID PRIMARY KEY REFERENCES users(id),
  tin      TEXT,
  kind     TEXT NOT NULL DEFAULT 'individual' CHECK (kind IN ('individual','corporate')),
  wht_rate NUMERIC(5,4) NOT NULL DEFAULT 0,
  exempt   BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS tax_withholdings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID REFERENCES users(id),
  journal_id   UUID,
  gross_credit NUMERIC(14,2) NOT NULL,
  wht_rate     NUMERIC(5,4) NOT NULL,
  wht_amount   NUMERIC(14,2) NOT NULL,
  net_amount   NUMERIC(14,2) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wht_user ON tax_withholdings(user_id);

-- ---------------------------------------------------------------------------
-- Payout & remittance: turn accrued balances (and the WHT ledger) into
-- disbursement batches that require a SEPARATE approver before money moves.
-- Segregation of duties: ops drafts + executes, group lead approves.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payout_batches (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL CHECK (kind IN ('agent_payout','wht_remittance','gam_pool')),
  status       TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','REJECTED','EXECUTED','PARTIAL')),
  provider     TEXT NOT NULL DEFAULT 'cashless',
  total_amount NUMERIC(16,2) NOT NULL DEFAULT 0,
  created_by   UUID REFERENCES users(id),
  approved_by  UUID REFERENCES users(id),
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  executed_at  TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS payout_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id    UUID NOT NULL REFERENCES payout_batches(id),
  user_id     UUID REFERENCES users(id),   -- null for a remittance to an external body (FIRS)
  payee       TEXT,                         -- e.g. 'FIRS' for WHT remittance
  amount      NUMERIC(16,2) NOT NULL,
  status      TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','FAILED')),
  provider_ref   TEXT,
  failure_reason TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payout_items_batch ON payout_items(batch_id);
-- link a withholding record to the remittance batch that cleared it (null = unremitted)
ALTER TABLE tax_withholdings ADD COLUMN IF NOT EXISTS remitted_batch_id UUID REFERENCES payout_batches(id);

-- ---------------------------------------------------------------------------
-- Notifications / event log. A durable record of events that matter, written
-- inside the same transaction as the event, so a notification exists only if
-- the event actually committed. user_id is the recipient; role_scope records
-- the audience a broadcast targeted.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID REFERENCES users(id),
  role_scope TEXT,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT,
  data       JSONB,
  read       BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read, created_at DESC);

-- ---------------------------------------------------------------------------
-- Onboarding & KYC submission. A recruiter (Ambassador / Super-Agent / ops)
-- registers a new network member; KYC documents are attached per the chosen
-- tier; a Team Lead verifies the KYC is complete and a Group Lead approves,
-- which creates the real user account under the recruiter's upline.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS onboarding_applications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  login         TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  phone         TEXT,
  email         TEXT,
  role          TEXT NOT NULL CHECK (role IN ('agent','ambassador','super_agent')),
  proposed_upline_id UUID REFERENCES users(id),
  programme_id  TEXT,
  territory     TEXT,
  bvn           TEXT,
  nin           TEXT,
  kyc_tier      TEXT NOT NULL REFERENCES kyc_tiers(code),
  status        TEXT NOT NULL DEFAULT 'SUBMITTED'
                  CHECK (status IN ('SUBMITTED','VERIFIED','APPROVED','REJECTED')),
  reviewed_by   UUID REFERENCES users(id),
  created_user_id UUID REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS onboarding_documents (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES onboarding_applications(id),
  document       TEXT NOT NULL,
  reference      TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (application_id, document)
);

CREATE INDEX IF NOT EXISTS idx_farmers_agent   ON farmers(agent_id);
CREATE INDEX IF NOT EXISTS idx_farmers_status  ON farmers(status);
CREATE INDEX IF NOT EXISTS idx_journal_stage   ON settlement_journal(stage);
CREATE INDEX IF NOT EXISTS idx_audit_entity    ON audit_log(entity, entity_id);

COMMIT;
