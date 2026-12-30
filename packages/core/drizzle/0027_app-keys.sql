CREATE TABLE "madison_app_keys" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"last_used_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "madison_app_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "madison_app_keys" ADD CONSTRAINT "madison_app_keys_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "madison_app_keys_hash_idx" ON "madison_app_keys" USING btree ("workspace_id","key_hash");--> statement-breakpoint
CREATE POLICY "madison_own_workspace" ON "madison_app_keys" AS PERMISSIVE FOR ALL TO public USING ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), '')) WITH CHECK ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), ''));