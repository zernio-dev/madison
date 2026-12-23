CREATE TABLE "madison_workspace_limits" (
	"caps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"flagged_at" timestamp,
	"flag_reason" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_workspace_limits_workspace_id_pk" PRIMARY KEY("workspace_id")
);
--> statement-breakpoint
ALTER TABLE "madison_workspace_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "madison_own_workspace" ON "madison_workspace_limits" AS PERMISSIVE FOR ALL TO public USING ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), '')) WITH CHECK ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), ''));