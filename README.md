# DDSA Agriculture — Backend (self-build)

Production backend skeleton for the DDSA agriculture vertical. Built to the
specification **D-DEGREE/DDSA/2026/SBS-01**. This is the running foundation a
developer takes over — not a finished product. It implements the six-role access
model, the full enrol → verify → approve → settle workflow, the commission split
and the **collection-gated, cashless** settlement, with every external system
behind a stubbed adapter.

> Confidential — D-Degree Digital Hub internal.

## Processing models

DDSA runs three processing models over one shared money spine. A programme's
`processing_model` decides which engine its work flows through; both feed the
same commission ledger and the same collection-gated settlement.

- **PRPM — Piece-Rate.** An agent claims a priced task, completes it and submits; a Team Lead verifies. `/tasks`, `/programmes`.
- **EBPM — Enterprise Batch.** Bulk enrol + maker-checker, e.g. agriculture (farmer → verify → approve → prepare). `/agent`, `/review`.
- **CSPE — Cross-Sector.** The orchestrator (`src/services/cspe.js`): a verified unit from *either* model is activated into one ledger entry and one settlement journal. This is what lets many sectors share the same wallet and payout.

**Every sector runs on this one engine.** A sector is a catalog entry (`sectors`); a programme belongs to a sector and runs one model; the sector's capture form is config (`programmes.field_schema`), and captured values live in `tasks.details`. **Adding a sector is configuration, not new code** — the seed ships Agriculture (EBPM) plus Banking, Insurance, Healthcare, Pension and more (PRPM), and your team adds the rest through `/sectors` and `/programmes`.

**Programme economics (v0.3).** A programme carries `rate` per `unit_label`, plus `mat` (Minimum Assigned Target), `tat` and `kpi_multiplier` — mirroring the Agent Hub's `PROG_ECON`. Each activation counts toward the agent's **MAT cycle** (`GET /agent/mat`): jobs vs target, met, and KPI boost (jobs beyond MAT). Agents carry an `agent_type` + `capabilities` (`GET /agent/profile`). The sector×product catalogue (`/products`) and the KYC tier matrix (`/kyc/matrix`) are reference data derived from the frontends (see DC-01).

## Stack

- Node.js (Express), PostgreSQL (`pg`)
- JWT auth + role-based access control
- No ORM — plain parameterised SQL, so the schema is explicit and auditable

## Run it locally

```bash
cp .env.example .env          # then edit JWT_SECRET
npm install
docker compose up -d          # starts PostgreSQL 16 (matches DATABASE_URL in .env.example)
npm run migrate               # apply db/schema.sql
npm run seed                  # six roles + sector programmes + products + KYC tiers
npm start                     # listens on :4000
```

No Docker? Point `DATABASE_URL` at any PostgreSQL 14+ (a managed instance in
production) and run the same `migrate` / `seed` / `start`.

## Tested end to end

`npm test` runs `test/e2e.js` against the running server + database. It drives
the whole platform and asserts the result — this is proven, not just
syntax-checked:

- all six roles authenticate; RBAC refuses the wrong role (403); bad password (401)
- EBPM: enrol → submit → verify → (team lead cannot approve) → approve → prepare; PII masked
- settlement: allocate (the 450 split, GAM 45) → reserve → **execute refused before collection (409)** → confirm → execute → WALLET; agent accrues 225
- PRPM: a banking task (rate 600) → claim → submit → verify → settle; agent accrues 300
- **CSPE: both land in one wallet (525) — two models, one money spine**
- MAT cycle counts jobs; products and KYC matrix served; sponsor sees the realised activation; dashboard aggregates are live; upline shares held pending

Latest run: **25 passed, 0 failed.**

Seeded logins (test password `passwordpassword` — **change before any pilot**):
`agent` (Field Agent), `agric.teamlead` (Team Lead), `agric.grouplead` (Group
Lead), `ops.admin` (DDSA Operations/Admin), `agric.sponsor` (Sponsor Bank),
`agric.offtaker` (Offtaker).

## API map

| Surface | Role | Key endpoints |
| --- | --- | --- |
| `/auth` | all | `POST /auth/login`, `GET /auth/me` |
| `/agent` | agent | EBPM: `GET/POST /farmers`, `PUT /farmers/:id`, `POST /farmers/:id/{farm,eop,submit,prepare-earnings}`, `GET /wallet`, `GET /profile`, `GET /mat` |
| `/tasks` | agent, team_lead | PRPM: `GET /tasks`, `GET /tasks/mine`, `POST /tasks/:id/{claim,submit}` (agent), `POST /tasks/:id/verify` (team_lead) |
| `/sectors` | all / ops_admin | `GET /sectors` (catalog), `POST /sectors` (admin) |
| `/products` | all / ops_admin | `GET /products` (sector×product catalogue), `POST /products` (admin) |
| `/kyc` | all | `GET /kyc/matrix` (tiers + document matrix) |
| `/programmes` | ops_admin | CSPE control: `GET /programmes`, `POST /programmes` (with `field_schema` + economics), `POST /programmes/:id/tasks` |
| `/review` | team_lead, group_lead | EBPM: `GET /queue`, `POST /farmers/:id/{verify,approve,return}` |
| `/ops` | ops_admin | `GET /work`, `POST /work/:journalId/{allocate,reserve,confirm-collection,execute}`, `GET /dashboard` |
| `/partner` | sponsor_bank | `GET /collection` |
| `/offtake` | offtaker | `GET /` |

## End-to-end (the pilot pass condition)

1. `agent` enrols a farmer, maps the farm, captures EOP, submits.
2. `agric.teamlead` (Team Lead) verifies (SUBMITTED → VERIFIED).
3. `agric.grouplead` (Group Lead) approves (VERIFIED → APPROVED) — cannot be the same user who verified.
4. `agent` prepares earnings → writes the commission ledger (₦450 split) and opens the settlement journal.
5. `ops.admin` allocates → reserves → (execute is **refused** here) → confirms collection → executes.
6. The agent wallet `balance_accrued` rises by the agent share (₦225) — **only after** collection.
7. `agric.sponsor` (Sponsor Bank) sees the farmer at `WALLET` with the settlement and collection references.

## What is real vs stubbed

**Real:** auth + RBAC, the workflow state machine, separation of duties, the
commission split, the collection gate, cashless wallet accrual, live dashboard
aggregates, append-only audit, PII masking in reads.

**Stubbed (adapters in `src/adapters/`):** FCMB disbursement/collection, KYC
(NIMC/NIBSS), payout. All disabled while `CASHLESS=true`.

## Before a real pilot — do not skip (SBS-01 §NDPA and security)

- [ ] Encrypt `nin`/`bvn` at rest (pgcrypto or app-level envelope encryption).
- [ ] Replace the KYC stub with real NIMC/NIBSS validation.
- [ ] Capture and store NDPA consent at enrolment (table `consents` exists).
- [ ] Rotate `JWT_SECRET`; move all secrets to a vault.
- [ ] Rate-limit `/auth/login`; add account lockout.
- [ ] Daily automated backups with a tested restore; documented DR.
- [ ] Independent penetration test before turning `CASHLESS` off.
- [ ] Only then wire the FCMB and payout adapters and set `CASHLESS=false`.

## Layout

```
db/schema.sql            data model
scripts/migrate.js       apply schema
scripts/seed.js          six roles + demo programme
src/config.js            env config
src/db.js                pg pool + withTransaction
src/middleware/          auth (JWT/RBAC), audit, error
src/services/            commission (split), settlement (pipeline + gate)
src/adapters/            fcmb, kyc, payments  (stubbed)
src/routes/              auth, farmers(agent), review, operations, partner, offtake
src/app.js / server.js   wiring + boot
```
