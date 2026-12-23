-- The users of an older Madison whose data a hosted Madison took over (madison/cloud/adopt.ts): the sign-in may link a
-- Google account to such a user row once, at the same verified address. A new table: no existing row changes. And one
-- Google account per user, and per Google account one user (cloud-auth.ts): two unique indexes on the Google rows of
-- madison_auth_accounts, a small table; a self-hosted install has no Google rows, so no existing row can break them.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "madison_adopted_users" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"linked_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "madison_adopted_users" ADD CONSTRAINT "madison_adopted_users_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_accounts_google_user_idx" ON "madison_auth_accounts" USING btree ("user_id") WHERE "madison_auth_accounts"."provider_id" = 'google';--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_accounts_google_account_idx" ON "madison_auth_accounts" USING btree ("account_id") WHERE "madison_auth_accounts"."provider_id" = 'google';