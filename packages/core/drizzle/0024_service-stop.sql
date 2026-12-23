-- ZERNIO-5031: whether staff stopped the whole hosted service (limits/service-stop.ts). It only adds one function and changes no row.
-- The state is the newest of two audit rows under `_global`, a scope that no workspace of the app's logins has. Like the
-- functions of 0020 it runs as the tables' owner, so it is narrow: it takes nothing and gives one yes or no, without who or why.
-- Only madison_tenant may call it (db/roles.ts grants it again on each run).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION "madison_service_stopped"()
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    select coalesce((
      select a.action = 'limits.service_stopped' from public.madison_audit a
      where a.workspace_id = '_global' and a.action in ('limits.service_stopped', 'limits.service_started')
      order by a.created_at desc, a.id desc limit 1
    ), false)
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "madison_service_stopped"() FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN
    GRANT EXECUTE ON FUNCTION "madison_service_stopped"() TO madison_tenant;
  END IF;
END $$;
