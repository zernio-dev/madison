-- ZERNIO-4957: one plan, `free` (the free tier with the caps of Section 7b; no billing). Existing rows (`beta`) move to it
-- before the check is added. The ALTER locks madison_workspaces, a small table: the lock_timeout makes the migration fail
-- and roll back, instead of queueing every query behind a long one; run it again later.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
UPDATE "madison_workspaces" SET "plan" = 'free' WHERE "plan" <> 'free';--> statement-breakpoint
ALTER TABLE "madison_workspaces" ALTER COLUMN "plan" SET DEFAULT 'free';--> statement-breakpoint
ALTER TABLE "madison_workspaces" ADD CONSTRAINT "madison_workspaces_plan_check" CHECK ("madison_workspaces"."plan" in ('free'));
