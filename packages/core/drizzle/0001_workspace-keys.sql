DROP INDEX "madison_agent_jobs_requested_idx";--> statement-breakpoint
DROP INDEX "madison_campaign_scorecards_campaign_date_idx";--> statement-breakpoint
DROP INDEX "madison_campaign_scorecards_date_idx";--> statement-breakpoint
DROP INDEX "madison_chat_events_session_seq_idx";--> statement-breakpoint
DROP INDEX "madison_chat_reports_session_idx";--> statement-breakpoint
DROP INDEX "madison_chat_routines_name_idx";--> statement-breakpoint
DROP INDEX "madison_chat_sessions_updated_idx";--> statement-breakpoint
DROP INDEX "madison_events_customer_at_idx";--> statement-breakpoint
DROP INDEX "madison_feed_items_dedupe_idx";--> statement-breakpoint
DROP INDEX "madison_feed_items_published_idx";--> statement-breakpoint
DROP INDEX "madison_feed_items_campaign_idx";--> statement-breakpoint
DROP INDEX "madison_finding_reviews_finding_idx";--> statement-breakpoint
DROP INDEX "madison_finding_reviews_job_finding_idx";--> statement-breakpoint
DROP INDEX "madison_findings_live_key_idx";--> statement-breakpoint
DROP INDEX "madison_findings_state_seen_idx";--> statement-breakpoint
DROP INDEX "madison_keyword_audit_items_spend_idx";--> statement-breakpoint
DROP INDEX "madison_keyword_audit_items_campaign_idx";--> statement-breakpoint
DROP INDEX "madison_keyword_audit_items_verdict_idx";--> statement-breakpoint
DROP INDEX "madison_keyword_audits_week_idx";--> statement-breakpoint
DROP INDEX "madison_keyword_audits_recent_idx";--> statement-breakpoint
DROP INDEX "madison_proposal_inputs_external_idx";--> statement-breakpoint
DROP INDEX "madison_proposal_inputs_status_idx";--> statement-breakpoint
DROP INDEX "madison_proposal_inputs_job_idx";--> statement-breakpoint
DROP INDEX "madison_proposals_recent_idx";--> statement-breakpoint
DROP INDEX "madison_proposals_job_idx";--> statement-breakpoint
DROP INDEX "madison_search_intents_text_idx";--> statement-breakpoint
DROP INDEX "madison_sweeps_kind_started_idx";--> statement-breakpoint
ALTER TABLE "madison_campaign_notes" DROP CONSTRAINT "madison_campaign_notes_customer_id_campaign_id_pk";--> statement-breakpoint
ALTER TABLE "madison_agent_jobs" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_campaign_notes" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_campaign_scorecards" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_chat_events" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_chat_reports" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_chat_routines" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_chat_sessions" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_events" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_feed_items" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_finding_reviews" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_findings" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_keyword_audit_items" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_keyword_audits" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_proposal_inputs" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_proposals" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_search_intents" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_state" DROP CONSTRAINT "madison_state_pkey";--> statement-breakpoint
ALTER TABLE "madison_state" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_sweeps" ALTER COLUMN "workspace_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "madison_campaign_notes" ADD CONSTRAINT "madison_campaign_notes_workspace_id_customer_id_campaign_id_pk" PRIMARY KEY("workspace_id","customer_id","campaign_id");--> statement-breakpoint
ALTER TABLE "madison_state" ADD CONSTRAINT "madison_state_workspace_id_customer_id_pk" PRIMARY KEY("workspace_id","customer_id");--> statement-breakpoint
CREATE INDEX "madison_agent_jobs_requested_idx" ON "madison_agent_jobs" USING btree ("workspace_id","customer_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_campaign_scorecards_campaign_date_idx" ON "madison_campaign_scorecards" USING btree ("workspace_id","customer_id","campaign_id","date");--> statement-breakpoint
CREATE INDEX "madison_campaign_scorecards_date_idx" ON "madison_campaign_scorecards" USING btree ("workspace_id","customer_id","date" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_chat_events_session_seq_idx" ON "madison_chat_events" USING btree ("workspace_id","session_id","seq");--> statement-breakpoint
CREATE INDEX "madison_chat_reports_session_idx" ON "madison_chat_reports" USING btree ("workspace_id","session_id");--> statement-breakpoint
CREATE INDEX "madison_chat_routines_name_idx" ON "madison_chat_routines" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "madison_chat_sessions_updated_idx" ON "madison_chat_sessions" USING btree ("workspace_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_events_customer_at_idx" ON "madison_events" USING btree ("workspace_id","customer_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_feed_items_dedupe_idx" ON "madison_feed_items" USING btree ("workspace_id","customer_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "madison_feed_items_published_idx" ON "madison_feed_items" USING btree ("workspace_id","customer_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_feed_items_campaign_idx" ON "madison_feed_items" USING btree ("workspace_id","customer_id","campaign_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_finding_reviews_finding_idx" ON "madison_finding_reviews" USING btree ("workspace_id","finding_id","sweep_started_at" DESC NULLS LAST,"created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_finding_reviews_job_finding_idx" ON "madison_finding_reviews" USING btree ("workspace_id","job_id","finding_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_findings_live_key_idx" ON "madison_findings" USING btree ("workspace_id","customer_id","key") WHERE "madison_findings"."state" <> 'resolved';--> statement-breakpoint
CREATE INDEX "madison_findings_state_seen_idx" ON "madison_findings" USING btree ("workspace_id","customer_id","state","last_seen_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_spend_idx" ON "madison_keyword_audit_items" USING btree ("workspace_id","audit_id","kind","cost_micros" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_campaign_idx" ON "madison_keyword_audit_items" USING btree ("workspace_id","audit_id","campaign_id");--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_verdict_idx" ON "madison_keyword_audit_items" USING btree ("workspace_id","audit_id","verdict");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_keyword_audits_week_idx" ON "madison_keyword_audits" USING btree ("workspace_id","customer_id","week_ending");--> statement-breakpoint
CREATE INDEX "madison_keyword_audits_recent_idx" ON "madison_keyword_audits" USING btree ("workspace_id","customer_id","week_ending" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_proposal_inputs_external_idx" ON "madison_proposal_inputs" USING btree ("workspace_id","customer_id","source","external_id");--> statement-breakpoint
CREATE INDEX "madison_proposal_inputs_status_idx" ON "madison_proposal_inputs" USING btree ("workspace_id","customer_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_proposal_inputs_job_idx" ON "madison_proposal_inputs" USING btree ("workspace_id","used_by_job_id");--> statement-breakpoint
CREATE INDEX "madison_proposals_recent_idx" ON "madison_proposals" USING btree ("workspace_id","customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_proposals_job_idx" ON "madison_proposals" USING btree ("workspace_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_search_intents_text_idx" ON "madison_search_intents" USING btree ("workspace_id","text");--> statement-breakpoint
CREATE INDEX "madison_sweeps_kind_started_idx" ON "madison_sweeps" USING btree ("workspace_id","kind","started_at" DESC NULLS LAST);