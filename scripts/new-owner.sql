-- Madison forgets who owns this install, and takes the next Zernio account that connects as the owner. A Madison that has an ad account or made a rule takes only an account of its own Zernio workspace.
-- scripts/new-owner runs it. It takes away the owner, their Zernio login and their stored Zernio key, and ends every session and every key of an app. The rest stays.
BEGIN;
-- Only a hosted Madison has this role (packages/core/db/roles.ts): its database has the logins of every customer.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN
    RAISE EXCEPTION 'This is the database of a hosted Madison: scripts/new-owner is only for an install of one person';
  END IF;
END $$;
-- The lock of every write of a login and of the key next to it (packages/core/madison/zernio-login/lock.ts), of each company folder
-- that this database knows: a renewal or a switch that runs now ends first, and one that comes later finds no owner. Last the lock of no
-- folder (`*`), for a first key that is stored now in a folder that has no row yet.
SELECT pg_advisory_xact_lock(hashtext('madison_zernio_login'), hashtext(workspace_id))
  FROM (SELECT DISTINCT workspace_id FROM madison_secrets WHERE workspace_id <> '*' ORDER BY workspace_id) AS known;
SELECT pg_advisory_xact_lock(hashtext('madison_zernio_login'), hashtext('*'));
-- The next owner takes this row away (install-owner.ts). It holds no secret. It is of the company folder that the owner had, so that
-- Madison still sees when it runs with another folder; `*` is of no folder, for an install that only had a key in its settings. Each run
-- writes a new text: a login that began before this run does not take the install over.
WITH had AS (
  SELECT DISTINCT workspace_id FROM madison_secrets
    WHERE name IN ('zernio-owner', 'zernio-login', 'zernio-api-key', 'zernio-owner-open')
)
INSERT INTO madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at)
  SELECT workspace_id, 'zernio-owner-open', gen_random_uuid()::text, '', now(), now()
    FROM (SELECT workspace_id FROM had UNION SELECT '*' WHERE NOT EXISTS (SELECT 1 FROM had)) AS places
  ON CONFLICT (workspace_id, name) DO UPDATE SET sealed = excluded.sealed, updated_at = now();
DELETE FROM madison_secrets WHERE name IN ('zernio-owner', 'zernio-login', 'zernio-api-key');
DELETE FROM madison_auth_sessions;
-- The keys of the owner's apps too (packages/core/madison/app-keys). A database of an older Madison has no such table.
DO $$ BEGIN
  IF to_regclass('public.madison_app_keys') IS NOT NULL THEN
    DELETE FROM madison_app_keys;
  END IF;
END $$;
COMMIT;
