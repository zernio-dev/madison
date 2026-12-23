-- ZERNIO-4957: row-level security holds the members and the invites like every workspace table. The two reads before a
-- workspace is known go through two narrow functions. They run as the tables' owner, whom the policies do not hold (no
-- FORCE), and give only what their argument names: the workspaces of one person (no address), and the one invite of a link
-- (its id is the SHA-256 of the link's token). Only madison_tenant may call them (db/roles.ts grants it again on each run).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
-- An invite of before had its link's token as its id: those links no longer open, so they are canceled.
UPDATE "madison_invites" SET "status" = 'canceled', "updated_at" = now() WHERE "status" = 'pending';--> statement-breakpoint
ALTER TABLE "madison_invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "madison_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "madison_own_workspace" ON "madison_invites" AS PERMISSIVE FOR ALL TO public USING ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), '')) WITH CHECK ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), ''));--> statement-breakpoint
CREATE POLICY "madison_own_workspace" ON "madison_members" AS PERMISSIVE FOR ALL TO public USING ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), '')) WITH CHECK ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), ''));--> statement-breakpoint
CREATE FUNCTION "madison_memberships_of"(user_id text)
  RETURNS TABLE (workspace_id text, role text, created_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ select m.workspace_id, m.role, m.created_at from public.madison_members m where m.user_id = $1 order by m.created_at, m.workspace_id $$;--> statement-breakpoint
CREATE FUNCTION "madison_invite_by_token"(token_hash text)
  RETURNS TABLE (id text, workspace_id text, email text, role text, status text, expires_at timestamp)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ select i.id, i.workspace_id, i.email, i.role, i.status, i.expires_at from public.madison_invites i where i.id = $1 $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "madison_memberships_of"(text), "madison_invite_by_token"(text) FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_tenant') THEN
    GRANT EXECUTE ON FUNCTION "madison_memberships_of"(text), "madison_invite_by_token"(text) TO madison_tenant;
  END IF;
END $$;
