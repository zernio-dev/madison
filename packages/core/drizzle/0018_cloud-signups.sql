-- ZERNIO-5007: the sign-ups of a hosted Madison's Google sign-in (schema/madison-signups.ts): one row per Google account. A new
-- empty table; its two foreign keys lock madison_auth_users and madison_workspaces for a moment: the lock_timeout makes the
-- migration fail and roll back, instead of queueing sign-ins behind a long transaction; run it again later.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "madison_signups" (
	"google_subject" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"free_workspace_id" text,
	"workspace_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "madison_signups" ADD CONSTRAINT "madison_signups_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_signups" ADD CONSTRAINT "madison_signups_free_workspace_id_madison_workspaces_id_fk" FOREIGN KEY ("free_workspace_id") REFERENCES "public"."madison_workspaces"("id") ON DELETE set null ON UPDATE no action;