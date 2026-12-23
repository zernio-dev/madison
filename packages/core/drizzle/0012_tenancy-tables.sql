CREATE TABLE "madison_audit" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"actor_user_id" text,
	"detail" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_invites" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"inviter_id" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "madison_invites_role_check" CHECK ("madison_invites"."role" in ('owner', 'admin', 'member')),
	CONSTRAINT "madison_invites_status_check" CHECK ("madison_invites"."status" in ('pending', 'accepted', 'rejected', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE "madison_members" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "madison_members_role_check" CHECK ("madison_members"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "madison_usage" (
	"day" date NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"jobs" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_usage_workspace_id_day_pk" PRIMARY KEY("workspace_id","day")
);
--> statement-breakpoint
CREATE TABLE "madison_workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"metadata" text,
	"settings" jsonb,
	"plan" text DEFAULT 'beta' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "madison_workspaces_id_check" CHECK ("madison_workspaces"."id" ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
	CONSTRAINT "madison_workspaces_status_check" CHECK ("madison_workspaces"."status" in ('active', 'suspended', 'deleting'))
);
--> statement-breakpoint
ALTER TABLE "madison_auth_sessions" ADD COLUMN "active_organization_id" text;--> statement-breakpoint
ALTER TABLE "madison_invites" ADD CONSTRAINT "madison_invites_workspace_id_madison_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."madison_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_invites" ADD CONSTRAINT "madison_invites_inviter_id_madison_auth_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_members" ADD CONSTRAINT "madison_members_workspace_id_madison_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."madison_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_members" ADD CONSTRAINT "madison_members_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "madison_audit_workspace_created_idx" ON "madison_audit" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "madison_invites_workspace_email_idx" ON "madison_invites" USING btree ("workspace_id","email");--> statement-breakpoint
CREATE INDEX "madison_invites_email_idx" ON "madison_invites" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_members_workspace_user_idx" ON "madison_members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "madison_members_user_idx" ON "madison_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_workspaces_slug_idx" ON "madison_workspaces" USING btree ("slug");