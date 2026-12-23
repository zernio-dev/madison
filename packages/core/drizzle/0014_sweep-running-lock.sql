-- ZERNIO-4974: the sweep lock. At most one running sweep of a kind per ad account: the unique index refuses a second one, in
-- place of a read and then an insert, which two runners could both pass. Before the index, every running row but the newest
-- of its (workspace, account, kind) is closed as failed, or the index could not be made. Drizzle runs all of it in one
-- transaction; the table lock keeps a scheduler of the old code from adding a second running row between the two.
LOCK TABLE "madison_sweeps" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "madison_sweeps" SET "status" = 'failed', "finished_at" = now() AT TIME ZONE 'UTC', "updated_at" = now() AT TIME ZONE 'UTC', "error" = 'abandoned: a second running sweep of its kind' WHERE "id" IN (SELECT "id" FROM (SELECT "id", row_number() OVER (PARTITION BY "workspace_id", "customer_id", "kind" ORDER BY "started_at" DESC, "id" DESC) AS "rank" FROM "madison_sweeps" WHERE "status" = 'running') AS "ranked" WHERE "rank" > 1);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_sweeps_running_idx" ON "madison_sweeps" USING btree ("workspace_id","customer_id","kind") WHERE "madison_sweeps"."status" = 'running';