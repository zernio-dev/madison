-- ZERNIO-4760: the internal id of the self-hosted owner was `owner@madison.local`, an address that reached the browser in answers.
-- It is now `local-owner`, which is no email address. Every place that holds it as "who" changes in this one migration, which
-- drizzle runs in one transaction. A hosted database has no such value: every statement then changes no row.
UPDATE "madison_auth_users" SET "email" = 'local-owner' WHERE "email" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_chat_sessions" SET "user_email" = 'local-owner' WHERE "user_email" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_chat_routines" SET "user_email" = 'local-owner' WHERE "user_email" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_chat_reports" SET "created_by_email" = 'local-owner' WHERE "created_by_email" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_agent_approvals" SET "approved_by" = 'local-owner' WHERE "approved_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_campaign_notes" SET "staff_note_by" = 'local-owner' WHERE "staff_note_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_findings" SET "acked_by" = 'local-owner' WHERE "acked_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_feed_items" SET "feedback_by" = 'local-owner' WHERE "feedback_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_feed_items" SET "dismissed_by" = 'local-owner' WHERE "dismissed_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_proposals" SET "decided_by" = 'local-owner' WHERE "decided_by" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_events" SET "actor" = 'local-owner' WHERE "actor" = 'owner@madison.local';--> statement-breakpoint
UPDATE "madison_events" SET "details" = replace("details"::text, 'owner@madison.local', 'local-owner')::jsonb WHERE "details"::text LIKE '%owner@madison.local%';--> statement-breakpoint
UPDATE "madison_chat_events" SET "payload" = replace("payload"::text, 'owner@madison.local', 'local-owner')::jsonb WHERE "payload"::text LIKE '%owner@madison.local%';
