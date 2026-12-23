-- ZERNIO-5011: the kill switch sums one day of madison_usage across all workspaces (limits/pg.ts › PgSpendLedger), and
-- the primary key starts with workspace_id. CREATE INDEX blocks writes to the table while it runs: the lock_timeout makes the
-- migration fail and roll back instead of queueing every query behind a long one; run it again later.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE INDEX "madison_usage_day_index" ON "madison_usage" USING btree ("day");