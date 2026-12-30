# Madison's database

Madison keeps its `madison_*` tables in its own Postgres 18 database (`DATABASE_URL`), not in Zernio's.

Four tables, `madison_auth_*`, hold the web app's login: users, sessions, accounts and the logins under way (`schema/madison-auth.ts`). better-auth writes them. They have no `workspace_id`, because a person logs in before a workspace is known. `end-sessions.ts` signs one person out everywhere (`apps/web/README.md`).

Three tables hold the workspaces of a hosted Madison with many of them (`MADISON_MODE=cloud`, `schema/madison-tenancy.ts`): `madison_workspaces` (one row per workspace: name, settings, plan, status), `madison_members` (who belongs, as `owner`, `approver`, `member` or `viewer`: see the levels in `apps/web/README.md`) and `madison_invites`. They are the tables of better-auth's organization plugin, so their keys are better-auth's field names. A self-hosted install has them empty: its one workspace is `workspace.id` in its madison.yaml.

Each of the other 28 tables has `workspace_id`, so one database serves every workspace. It has no default: every insert names the caller's workspace. Every primary key and unique index of natural columns starts with it (the generated 24-character `id` keys stay alone, because they are unique in the whole database), and every read filters on it. One index does not start with it: `madison_usage_day_index`, for the staff login's sum of one day across all workspaces (the kill switch).

## Audit, export and delete of a workspace

- **Audit:** `madison_audit` records who did what to a workspace: an export, a delete, a key saved or removed, a member change, a change of its limits (`madison/audit-log.ts` has the list of actions). A row has the action, the person and a few plain facts; the row of a confirmed ad change also has its old and new values (`chat/pushed-changes.ts`), and a second row says how a long write ended. It never holds a secret or message text. On a self-hosted install, which has one person, the key rows name no person.
- **Export:** `madison/workspace-exit/export.ts` reads every row of one workspace from every table of `workspace-exit/tables.ts` into one zip, with the brain (its files under `brain/` in a hosted Madison, its zip `brain.zip` in a self-hosted one) and, in a hosted Madison, the events of each chat from the workspace's Durable Object (`chats/<id>.json`). It reads each table and each chat in parts of about 2 to 4 MB, when the download comes to them, so a big one is more files (`rows/<table>.2.json`). It leaves out the sealed keys and the ids of invites. Route: `GET /api/workspace/export`, for the workspace's owner (in a self-hosted install, its one owner).
- **Delete:** `madison/workspace-exit/delete.ts`, in a hosted Madison only (`POST /api/workspace/delete` with `{ "confirm": "<workspace id>" }`, owner only). It refuses a workspace that was adopted from an older install (409, audit row `workspace.adopted`). It marks the workspace `deleting`, stops its runs, removes its Durable Object state, its sandbox and its R2 files through `workspace-exit/stores.ts`, then removes every row of the workspace in every table but `madison_usage`, and every session in it, in one transaction. What stays: one audit row `workspace.deleted` (the record), staff's `limits.*` audit rows, the use of each day in numbers (`madison_usage`: the kill switch adds it up), and the workspace row, emptied and `deleting` for good, as a tombstone so that its id is never given to a new workspace. A delete that failed before the rows went is finished by the same call again: its owner still gets in to the page `/delete-workspace` for that, and to nothing else. After a delete, the Google account may have a new free workspace from the next UTC day (`madison_signups`, `cloud/new-workspace.ts`), but not when staff had suspended this one, and not in a month in which this one used up its infrastructure limit. `withWorkspace` and `withRequestWorkspace` refuse a workspace that is `deleting` (`WorkspaceDeletedError`), so work that began before the delete writes no row after it. Code that writes elsewhere for a workspace (Zernio, R2) must ask itself: `services/sync-rules.ts` and `brain/store/r2.ts` do, and a save of the check settings (`setup/check-settings.ts`) holds its row again before each change.
- **A new table with `workspace_id`** must go in `WORKSPACE_TABLES` of `workspace-exit/tables.ts`, before any table that it points at. `madison/__tests__/workspace-exit.test.ts` fails until it is there. `apps/scheduler/src/workspace-exit.test.ts` checks on a real Postgres (CI) that an export and a delete reach every row of their workspace in every table and no row of another.

`getDb()` (`client.ts`) gives one pool per process. On Cloudflare Workers (the cloud web app) a connection must not serve two requests, so the Worker entry wraps each request in `withRequestDatabase` (`request-database.ts`) with Hyperdrive's connection string, and `getDb()` gives that request a pool of its own (5 connections at most).

## Roles

A local Madison uses the one login of `compose.yaml`. A server can give each caller its own login role, with its own password. `db/roles.ts` creates them; it can run again at any time and only brings each role back to its definition (password, grants, timeouts). It reads the passwords from an env file, never from the command line:

```sh
node --env-file <env file> packages/core/db/roles.ts
```

| role                | caller                                                                                                                 | rights                                                                  | timeouts                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------- |
| `postgres`          | migrations and role management, by a person or the cloud deploy; never an app                                          | owns every table                                                        | none                                                |
| `madison_web`       | the web app                                                                                                            | read and write every table (`pg_read_all_data`, `pg_write_all_data`)    | 60 s statement, 10 s lock, 60 s idle in transaction |
| `madison_scheduler` | the scheduler                                                                                                          | read and write every table                                              | same as `madison_web`                               |
| `madison_staff`     | a hosted Madison only: the admin page, the kill switch and one yes or no across workspaces (`own-rules.repository.ts`) | read and write every table, every workspace (never in `madison_tenant`) | same as `madison_web`                               |

The env file holds `MADISON_MIGRATIONS_URL` (role `postgres`), `MADISON_WEB_PASSWORD` and `MADISON_SCHEDULER_PASSWORD`, and with
`MADISON_MODE=cloud` also `MADISON_STAFF_PASSWORD`. After its work it reads the roles back and fails, with names only, when
one has a power that no login of Madison may have (superuser, `CREATEROLE`, `CREATEDB`, `BYPASSRLS`, replication), or in
cloud mode when `madison_web` or `madison_scheduler` is not a member of `madison_tenant`, or `madison_staff` is.

## Row-level security

Every table with `workspace_id` has row-level security and one policy, `madison_own_workspace` (`schema-helpers.ts` ›
`workspaceRowSecurity`, migration `0015`; `madison_members` and `madison_invites` since `0020`). The migration stops after 10 s
waiting for a table lock and changes nothing then: run it again at a quieter time.

- **Who it holds:** only a login that is a member of the group role `madison_tenant`. Such a login reads and writes a row
  only when its `workspace_id` is the transaction's `app.workspace_id`. With no workspace set (no setting, or the empty text
  that a pooled connection keeps after one) it sees no row and every insert fails.
- **Who it does not hold:** every other login sees every row, as before: a self-hosted install (the one login of
  `compose.yaml`, or the owner of its own Postgres), the login roles above on a database without `madison_tenant`, the
  tables' owner and a superuser. So the migration changes nothing for them.
- **Turning it on (a hosted Madison with many workspaces only):** run `db/roles.ts` with `MADISON_MODE=cloud` in its env
  file. It makes `madison_tenant` (no login), makes `madison_web` and `madison_scheduler` members of it, and takes
  `madison_staff` out of it (that login reads every workspace, for the admin page, the kill switch and one yes or no across workspaces). Then every read
  and write of those roles must run in `withWorkspace`. A role and its membership belong to the whole Postgres server, not
  one database: this holds those roles in every database of that server. To turn it off, run
  `REVOKE madison_tenant FROM madison_web, madison_scheduler` as the owner; running `roles.ts` again does not. From then
  on `withWorkspace` of cloud mode refuses every transaction, so leave cloud mode first.
- **Setting the workspace:** `withWorkspace(id, run)` (`client.ts`). With `MADISON_MODE=cloud` it runs `run` in one
  transaction that starts with `set_config('app.workspace_id', id, true)`, and `getDb()` under it gives that transaction.
  The setting lasts for the transaction only, so it works through PgBouncer in transaction mode. It refuses unless its
  login is held: each transaction checks that the login is a member of `madison_tenant`, and at most every 60 s it checks
  that the login is no superuser, has no `BYPASSRLS` and is not the owner, and that every table with `workspace_id`
  (`madison_members` and `madison_invites` too) has row-level security on and its policy. The transaction runs on a
  connection of its own whose queries throw once it has ended, so a query built inside and sent after the end fails. Without `MADISON_MODE=cloud` it only names the workspace (`currentWorkspaceId()`) and uses
  the pool, as before.
- **A request's workspace:** `withRequestWorkspace(id, run)` (`client.ts`), which the web app's shared paths open for each
  request of a person (`withApiErrors` for routes, `withStaffWorkspace` for pages). It holds no connection: each statement
  of `getDb()` under it is a transaction of its own that first sets the workspace and checks the tenant role, and a drizzle
  transaction sets it right after its `begin`. A `withWorkspace` of the same workspace under it opens its own transaction.
- **No query cache in front of a held login:** a cache keyed on the query text and its parameters (Hyperdrive's) does not
  know `app.workspace_id`, and could answer one workspace's read with another's rows. The Hyperdrive configs of the
  logins that row-level security holds have caching off: `scripts/cloud/hyperdrive.mjs` makes them so, and the deploy
  refuses a config with it on.
- **No `FORCE`:** the owner (`postgres` on a hosted database) is not held. Only migrations and a person log in as the
  owner, and a data migration (such as `0008`) must still change every workspace's rows. The check above keeps the app off
  such a login in cloud mode.
- **Not covered:** foreign keys and unique indexes are checked across workspaces, so a write can learn that a row with a
  given id exists elsewhere. `madison_workspaces` has no policy, so a held login reads every workspace's name, plan, status and Zernio
  workspace id. A workspace's company settings are therefore in `madison_workspace_settings`, which is held. The login tables
  (`madison_auth_*`, `madison_adopted_users`) and `madison_signups` have no policy either: a held login reads every person's email and
  session row there, so each query there names the person or joins the members of one workspace; only the cleanup of expired sessions and login checks covers everybody. What is read of members and invites before a workspace is
  known goes through functions that run as the tables' owner (`madison_memberships_of`, `madison_invite_by_token`,
  `madison_invites_of_person`; migrations `0020` and `0022`): each takes one id and gives only what that step needs. The id of an
  invite is the hash of its link's token. The daily purge asks one such function which workspaces have a chat or a routine past its 30 days
  in Deleted (`madison_workspaces_with_due_deletes`, migration `0025`): it takes a time and gives only their ids, and only `madison_scheduler` may call it.
- **Tests:** `__tests__/workspace-column.test.ts` checks the policy of each table; `apps/scheduler/src/row-security.test.ts`
  checks on a real Postgres (CI) the owner, a login role without `madison_tenant`, a member of it, and `withWorkspace`.

## Changing the schema

1. Change `db/schema/*.ts`.
2. `pnpm --filter @madison/core db:generate --name <what-it-does>` writes the next `drizzle/NNNN_*.sql`. Never edit it by hand. When another migration lands on main first, take your files out, rebase and generate again: the `when` of yours in `drizzle/meta/_journal.json` must be later than every other one and not in the future. drizzle skips an older one with no error; `db/__tests__/migrations-journal.test.ts` is red then, and `db/migrate.ts` refuses then, before it changes anything. Never change the `when` of a released migration: a database that has it would run its SQL again. If a released one is refused somewhere, replace it: take it out of `drizzle/`, and add a newest one that does the same and also works where the old one ran (`db:generate --custom`, then write its SQL by hand, with `IF NOT EXISTS`). Number the ones behind it again and keep their `when`. Replace one that needs the old one too. `check-adopt` (`db/cloud-setup.ts`) then refuses a database that ran the old one.
3. Apply it before the code that uses it runs:
   - With one login, as in `compose.yaml`: `pnpm start` in the repo root applies the missing migrations to `DATABASE_URL`, then starts the scheduler.
   - With a login role per caller: a person runs `pnpm --filter @madison/core db:migrate` with `MADISON_MIGRATIONS_URL` first. Then start the scheduler with `pnpm --filter @madison/scheduler start`, which applies no migration. Do not use the root `pnpm start` there: it migrates `DATABASE_URL`, and the app roles cannot alter tables.

   - The hosted cloud: `.github/workflows/cloud-db-setup.yml` sets up a new database from one password, the `postgres` login in its environment's `MADISON_MIGRATIONS_URL`: it refuses a database that holds rows in any schema, or a server that already has the Madison login roles or another database of that login, unless the database carries its own marker (`db/cloud-setup.ts`); then it migrates, makes a password per login role (`db/roles.ts`) and puts them in the Hyperdrive configs. Its adopt mode (the inputs `adopt`, a workspace id, and `expected_rows`) instead takes over a database that holds an older install of one workspace, with all its rows: the adopt guard (`checkAdoptDatabase` in `db/cloud-setup.ts`) refuses it unless every row has that workspace id, the row count is the one typed, and no other login, grant or object can reach the rows (the host's own roles are named in the variable `MADISON_HOST_ROLES`); after the migrations and the roles, `apps/scheduler/src/cloud-adopt.ts` runs the guard again and adopts the workspace in one transaction (`madison/cloud/adopt.ts`; each stored user becomes a member, so it stops when one has no verified address on the list `ADOPT_ALLOWED_EMAILS`, which names each person in full, with no `@domain`), writes the marker, and checks the result as `madison_web` before the Hyperdrive configs are made. Each deploy (`.github/workflows/cloud-deploy.yml`) then runs the same check and applies the missing migrations with the same `MADISON_MIGRATIONS_URL` before the new Worker goes live. A migration that waits more than 10 s for a table's lock (`lock_timeout` of `db/migrate.ts`) is rolled back and fails the deploy. The Worker itself connects through Hyperdrive with the login that row-level security holds.

   `db/migrate.ts` refuses to run without `MADISON_MIGRATE_ON_START=1`, which only the root `pnpm start` and the cloud workflows set. It needs a direct (session) connection, not a pooler in transaction mode: it holds an advisory lock and sets `lock_timeout` (10 s) for its session, so a migration that waits longer for a table's lock rolls back, on a local start too; run it again later.

Make each change safe for the code that still runs: expand before the deploy, contract after the old code has stopped, an index built while writes wait as short as the table allows (the migrator runs every migration in one transaction, where `CREATE INDEX CONCURRENTLY` cannot run: a plain `CREATE INDEX` with a `lock_timeout`, as in 0017, on a small table), and a database default on every new NOT NULL column.
