# @madison/core

Madison's logic: the sweeps, detectors, rules, feed, chat and jobs, and the `madison_*` tables. It started in Zernio's app and follows its code layout. The web app (`apps/web/`) and the scheduler (`apps/scheduler/`) import it through the `@madison/core/*` path alias, as Zernio's apps import `@zernio/core/*`.

The folders keep the shape they had in Zernio's app, so the code keeps its relative imports:

| folder                      | what                                                                                                                                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `madison/`                  | the Madison logic, plus `workspaces.ts` and `user-rules/`: the Rules page's reads and writes of people's ad rules, through Zernio's API v2                                                                                                           |
| `db/`                       | the Drizzle client for Madison's own database (`DATABASE_URL`) and the table schemas; the tables, the roles and how to change the schema are in `db/README.md`                                                                                       |
| `drizzle/`                  | the migrations `drizzle-kit generate` writes from `db/schema` (`0000_baseline.sql` creates the first ones)                                                                                                                                           |
| `ads/`                      | `ZernioReads`: every read of Zernio's own data (campaigns, ad sets and ads), behind one interface; `google/match-negatives.ts`, and `google/negative-keyword-queries.ts` (the scheduler's negatives sweep); `meta-leads.ts`, the leads of a Meta row |
| `zernio-api/`               | the client for Zernio's public API (`/api/v1/*`) with a Zernio API key: `zernioApiFromEnv()` reads `ZERNIO_API_KEY` (older name: `ZERNIO_STAFF_API_KEY`) and `ZERNIO_URL` (default `https://zernio.com`)                                             |
| `api/`, `logger.ts`, `csv/` | small Zernio helpers the logic needs; `api/redact-*` is for the scheduler's logs. `api/error-codes.ts` has the codes of Zernio's public API only: do not add an internal one                                                                         |
| `classifier/`               | the client of the intent classifier, an outside API that the weekly keyword audit asks what each search wants (`CLASSIFIER_API_KEY`)                                                                                                                 |
| `ad-rules/`, `automations/` | Madison's versions of Zernio's API body schemas; only the rule tests read them                                                                                                                                                                       |

## Rules

- Every table has `workspace_id`, last, with no default: every insert names the caller's workspace, every read filters on it, and every primary key and unique index of natural columns starts with it. An install has one workspace (`madison/workspaces.ts`).
- The company's settings (workspace id, ad accounts, schedules) come from one reader, `madison/company-config.ts`: `madison.yaml` in `MADISON_COMPANY_DIR` (default `company/` at the repo root), then the JSON in `MADISON_COMPANY_CONFIG`, then defaults that name no company: no ad account is watched, and nobody is on the login list. `examples/company/madison.yaml` shows the keys. The settings are read once, when the modules load: restart after a change. Only the ad accounts of `madison.yaml` are read again (`refreshAccounts` in `madison/config.ts`), and for the scheduler's routines the `allowedEmails`: the login uses a changed list after a restart. The browser cannot read them, so a client component gets what it needs from the server (`apps/web/app/(app)/platform.tsx`, `useWatchedAccounts`).
- Madison's database has none of Zernio's tables. Read Zernio's data through `@madison/core/ads` only. With no `setZernioReads` call, `zernioReads()` reads Zernio's public API with `ZERNIO_API_KEY` (older name: `ZERNIO_STAFF_API_KEY`) from `process.env` (the web app). A runtime with no `process.env` calls `setZernioReads(zernioApiReads(zernioApiFromEnv(env)))` at startup. No code reads Zernio's tables.
- On the API: ad object names through `zernio-api/ad-objects.ts` (`GET /api/v1/ads`, `/ads/ad-sets`, `/ads/campaigns` with id lists and `includeMetrics=false`). Not yet: placing staged ad changes. A read the API does not serve yet throws and says why.
- `ad-rules/` and `automations/` must match what Zernio's `/v1/ads/rules` and `/v1/automations` accept. When Zernio changes those schemas, make the same change here.

## Tests and type check

```sh
pnpm --filter @madison/core test
pnpm --filter @madison/core typecheck
```

CI (the job `core` of `.github/workflows/ci.yml`) runs both on GitHub's runners.
