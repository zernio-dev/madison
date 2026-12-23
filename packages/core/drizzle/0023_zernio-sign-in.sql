-- ZERNIO-5051: the sign-in with Zernio beside Google. It changes no row.
-- One Zernio account belongs to one person, and a person has at most one: the two unique indexes hold that also between two sign-ins
-- at the same moment. If the table already breaks the rule, the index is not made, the migration stops as a whole and the deploy
-- keeps the version before.
-- `zernio_workspace_id` is the workspace at Zernio that a Madison workspace is connected to. No secret.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "madison_workspaces" ADD COLUMN "zernio_workspace_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_accounts_zernio_user_idx" ON "madison_auth_accounts" USING btree ("user_id") WHERE "madison_auth_accounts"."provider_id" = 'zernio';--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_accounts_zernio_account_idx" ON "madison_auth_accounts" USING btree ("account_id") WHERE "madison_auth_accounts"."provider_id" = 'zernio';--> statement-breakpoint
CREATE INDEX "madison_workspaces_zernio_workspace_idx" ON "madison_workspaces" USING btree ("zernio_workspace_id");