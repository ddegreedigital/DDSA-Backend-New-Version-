# Migrating the 2025 DDSA roster (MongoDB) into this backend

The 2025 system stores agents, ambassadors and super-agents as documents in a
MongoDB `users` collection. This backend is PostgreSQL. Migration is two steps,
run **where your data lives** — live PII never leaves your environment.

## 1. Export the users collection

```bash
mongoexport --uri "<your-mongo-uri>" --collection users --jsonArray --out users.json
```

## 2. Map the export into the import contract

```bash
node scripts/map-legacy-mongo.js users.json > legacy-contract.json
# Admins are skipped by default; to bring them in as ops_admin:
#   node scripts/map-legacy-mongo.js users.json --admins=ops > legacy-contract.json
```

## 3. Import (dry run first, then commit)

```bash
# Point at the target database
export DATABASE_URL="postgres://ddsa:ddsa@localhost:5432/ddsa_agric"

node scripts/import-legacy.js legacy-contract.json            # validates, writes nothing
node scripts/import-legacy.js legacy-contract.json --commit   # writes, inside one transaction
```

The commit is **idempotent** (keyed on `users.legacy_id` = the Mongo `_id`), so
re-running never duplicates. One-time passwords are written to a
`legacy-import-credentials-*.json` file — distribute securely, then delete it.

## Field mapping (legacy → new)

| 2025 Mongo (`users`)                               | This backend (`users`)        |
|----------------------------------------------------|-------------------------------|
| `_id`                                              | `legacy_id` (upline key)      |
| `platform_id`                                      | `login` (deduped if needed)   |
| `first_name` + `last_name`, else `businessName`    | `full_name`                   |
| `role` Agent / Ambassador / Super Agent            | `agent` / `ambassador` / `super_agent` |
| `role` Admin                                       | skipped (or `ops_admin` with `--admins=ops`) |
| `who_referred_you.userID` (the referral chain)     | `upline_id`                   |
| `mobile`, `email`                                  | `phone`, `email`              |
| `agent_type` Field / Shop                          | `agent_type`                  |
| `verification_details.documents[BVN\|NIN].id_number` | `bvn` / `nin` (stored, API-masked) |
| primary `bank_accounts[]` (`sort_code`, `account_number`) | `bank_code`, `nuban`   |

## Notes & decisions for you

- **What comes across:** identity, role, the upline hierarchy, agent type,
  contact, KYC doc numbers (BVN/NIN), and the primary bank account. That is the
  roster and the network — enough to operate.
- **What does not:** 2025 wallet balances, jobs, subscriptions/plans and
  transaction history are deliberately left out — the money model is different
  here and importing stale balances would be misleading. Earnings start clean.
- **Bank code:** the 2025 data has `sort_code` + `bank_name`, not a 3-digit NIP
  code. `sort_code` is carried into `bank_code`; confirm these resolve for NIP
  transfers before enabling real FCMB payouts for migrated members.
- **Plans → tiers:** 2025 Basic/Premium/Ultimate are not mapped to KYC tiers
  automatically; set tiers via the onboarding/KYC flow if you need them.
- **Verify count after import** against the Mongo totals per role before going live.
