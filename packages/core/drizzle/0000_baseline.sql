CREATE TABLE "madison_agent_jobs" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"kind" text NOT NULL,
	"sweep_id" char(24),
	"params" jsonb NOT NULL,
	"reason" text NOT NULL,
	"candidates" jsonb NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"cost_usd" double precision,
	"requested_at" timestamp NOT NULL,
	"finished_at" timestamp,
	"outcome" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_agent_jobs_kind_check" CHECK ("madison_agent_jobs"."kind" in ('hourly-triage','daily-review','weekly-review','keyword-audit','proposals')),
	CONSTRAINT "madison_agent_jobs_reason_check" CHECK ("madison_agent_jobs"."reason" in ('opened','escalated','moved','stale','requested','scheduled')),
	CONSTRAINT "madison_agent_jobs_status_check" CHECK ("madison_agent_jobs"."status" in ('requested','not-accepted','succeeded','failed','invalid-result'))
);
--> statement-breakpoint
CREATE TABLE "madison_campaign_notes" (
	"customer_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text,
	"staff_note" text,
	"staff_note_by" text,
	"staff_note_at" timestamp,
	"madison_note" text,
	"madison_note_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_campaign_notes_customer_id_campaign_id_pk" PRIMARY KEY("customer_id","campaign_id"),
	CONSTRAINT "madison_campaign_notes_staff_note_length_check" CHECK (char_length("madison_campaign_notes"."staff_note") <= 2000),
	CONSTRAINT "madison_campaign_notes_madison_note_length_check" CHECK (char_length("madison_campaign_notes"."madison_note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "madison_campaign_scorecards" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"date" date NOT NULL,
	"campaign_name" text,
	"channel_type" text,
	"day" jsonb NOT NULL,
	"windows" jsonb NOT NULL,
	"cpa" jsonb NOT NULL,
	"efficiency" jsonb NOT NULL,
	"impression_share" jsonb,
	"ad_strength" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_chat_events" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"session_id" char(24) NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"ts" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_chat_reports" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"session_id" char(24) NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"blocks" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_chat_reports_revision_check" CHECK ("madison_chat_reports"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "madison_chat_routines" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"prompt" text NOT NULL,
	"user_email" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"scope" jsonb,
	"schedule" jsonb,
	"thread" text DEFAULT 'new' NOT NULL,
	"thread_session_id" char(24),
	"kind" text DEFAULT 'routine' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp,
	"last_run_at" timestamp,
	"last_session_id" char(24),
	"last_error" text,
	"run_count" integer DEFAULT 0 NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_chat_sessions" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"sdk_session_id" text,
	"user_email" text NOT NULL,
	"title" text,
	"status" text DEFAULT 'idle' NOT NULL,
	"permission_mode" text DEFAULT 'default' NOT NULL,
	"model" text,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"routine_id" char(24),
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_chat_sessions_status_check" CHECK ("madison_chat_sessions"."status" in ('idle','queued','running','waiting','closed')),
	CONSTRAINT "madison_chat_sessions_permission_mode_check" CHECK ("madison_chat_sessions"."permission_mode" in ('default','plan'))
);
--> statement-breakpoint
CREATE TABLE "madison_events" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"type" text NOT NULL,
	"at" timestamp NOT NULL,
	"severity" text NOT NULL,
	"campaign_id" text,
	"ad_group_id" text,
	"finding_id" char(24),
	"actor" text,
	"details" jsonb,
	"sweep_id" char(24),
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_events_type_check" CHECK ("madison_events"."type" in ('change','opened','escalated','resolved','acked','snoozed','unsnoozed','run-failed'))
);
--> statement-breakpoint
CREATE TABLE "madison_feed_items" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"campaign_id" text,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"actions" jsonb NOT NULL,
	"importance" text NOT NULL,
	"finding_ids" jsonb NOT NULL,
	"period" text NOT NULL,
	"writeup" jsonb,
	"source_job_id" char(24) NOT NULL,
	"published_at" timestamp NOT NULL,
	"feedback" text,
	"feedback_note" text,
	"feedback_by" text,
	"feedback_at" timestamp,
	"dismissed_at" timestamp,
	"dismissed_by" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_feed_items_kind_check" CHECK ("madison_feed_items"."kind" in ('alert','brief','digest','weekly')),
	CONSTRAINT "madison_feed_items_importance_check" CHECK ("madison_feed_items"."importance" in ('high','normal','low')),
	CONSTRAINT "madison_feed_items_feedback_check" CHECK ("madison_feed_items"."feedback" in ('agree','disagree'))
);
--> statement-breakpoint
CREATE TABLE "madison_finding_reviews" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"finding_id" char(24) NOT NULL,
	"sweep_started_at" timestamp NOT NULL,
	"job_id" char(24) NOT NULL,
	"important" boolean NOT NULL,
	"finding_severity" text NOT NULL,
	"verdict" text NOT NULL,
	"confidence" double precision NOT NULL,
	"cause" text NOT NULL,
	"explanation" text NOT NULL,
	"proposed_fix" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_finding_reviews_verdict_check" CHECK ("madison_finding_reviews"."verdict" in ('real','expected','noise'))
);
--> statement-breakpoint
CREATE TABLE "madison_findings" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"key" text NOT NULL,
	"check_key" text NOT NULL,
	"lifecycle" text NOT NULL,
	"title" text NOT NULL,
	"scope" jsonb NOT NULL,
	"severity" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"first_seen_at" timestamp NOT NULL,
	"last_seen_at" timestamp NOT NULL,
	"occurrences" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp,
	"snoozed_until" timestamp,
	"acked_by" text,
	"evidence" jsonb NOT NULL,
	"baseline" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_findings_severity_check" CHECK ("madison_findings"."severity" in ('info','warn','critical')),
	CONSTRAINT "madison_findings_state_check" CHECK ("madison_findings"."state" in ('open','acked','snoozed','resolved')),
	CONSTRAINT "madison_findings_lifecycle_check" CHECK ("madison_findings"."lifecycle" in ('condition','event'))
);
--> statement-breakpoint
CREATE TABLE "madison_keyword_audit_items" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"audit_id" char(24) NOT NULL,
	"kind" text NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text,
	"ad_group_id" text,
	"ad_group_name" text,
	"text" text NOT NULL,
	"match_type" text,
	"match_source" text,
	"criterion_id" text,
	"quality_score" integer,
	"keyword_status" text,
	"term_status" text,
	"impressions" integer NOT NULL,
	"clicks" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"conversions" double precision NOT NULL,
	"signals" text[] DEFAULT '{}' NOT NULL,
	"negated" boolean DEFAULT false NOT NULL,
	"headlines" jsonb,
	"landing_page" text,
	"intent" text,
	"intent_confidence" real,
	"verdict" text,
	"verdict_source" text,
	"reason" text,
	"lost_eur" double precision,
	"action" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_keyword_audit_items_kind_check" CHECK ("madison_keyword_audit_items"."kind" in ('keyword','search-term')),
	CONSTRAINT "madison_keyword_audit_items_verdict_check" CHECK ("madison_keyword_audit_items"."verdict" in ('mistake','fine','watch')),
	CONSTRAINT "madison_keyword_audit_items_verdict_source_check" CHECK ("madison_keyword_audit_items"."verdict_source" in ('jev','madison'))
);
--> statement-breakpoint
CREATE TABLE "madison_keyword_audits" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"week_ending" date NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"sweep_id" char(24),
	"totals" jsonb NOT NULL,
	"campaigns" jsonb NOT NULL,
	"campaign_reviews" jsonb,
	"summary" text,
	"lost_eur" double precision,
	"reviewed_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_proposal_inputs" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"summary" text,
	"published_at" timestamp,
	"status" text NOT NULL,
	"used_by_job_id" char(24),
	"outcome" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_proposal_inputs_source_check" CHECK ("madison_proposal_inputs"."source" in ('changelog','landing','email','youtube')),
	CONSTRAINT "madison_proposal_inputs_status_check" CHECK ("madison_proposal_inputs"."status" in ('baseline','new','used'))
);
--> statement-breakpoint
CREATE TABLE "madison_proposals" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"job_id" char(24) NOT NULL,
	"kind" text NOT NULL,
	"campaign_id" text,
	"title" text NOT NULL,
	"why" text NOT NULL,
	"priority" text NOT NULL,
	"input_ids" text[] DEFAULT '{}' NOT NULL,
	"draft" jsonb NOT NULL,
	"decision" text,
	"decision_note" text,
	"decided_by" text,
	"decided_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_proposals_kind_check" CHECK ("madison_proposals"."kind" in ('new-campaign','ad-group','keywords','ad-copy','video-ad')),
	CONSTRAINT "madison_proposals_priority_check" CHECK ("madison_proposals"."priority" in ('high','medium','low')),
	CONSTRAINT "madison_proposals_decision_check" CHECK ("madison_proposals"."decision" in ('accepted','rejected'))
);
--> statement-breakpoint
CREATE TABLE "madison_search_intents" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"intent" text NOT NULL,
	"confidence" real NOT NULL,
	"probabilities" jsonb NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_state" (
	"customer_id" text PRIMARY KEY NOT NULL,
	"change_event_cursor" text,
	"pending_findings" jsonb,
	"snapshot" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_sweeps" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"trigger" text NOT NULL,
	"customer_id" text NOT NULL,
	"started_at" timestamp NOT NULL,
	"finished_at" timestamp,
	"status" text DEFAULT 'running' NOT NULL,
	"summary" jsonb,
	"report" jsonb,
	"error" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text DEFAULT 'zernio' NOT NULL,
	CONSTRAINT "madison_sweeps_kind_check" CHECK ("madison_sweeps"."kind" in ('hourly','daily','weekly')),
	CONSTRAINT "madison_sweeps_trigger_check" CHECK ("madison_sweeps"."trigger" in ('cron','manual')),
	CONSTRAINT "madison_sweeps_status_check" CHECK ("madison_sweeps"."status" in ('running','ok','skipped','parked','failed'))
);
--> statement-breakpoint
ALTER TABLE "madison_chat_reports" ADD CONSTRAINT "madison_chat_reports_session_id_madison_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."madison_chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_keyword_audit_items" ADD CONSTRAINT "madison_keyword_audit_items_audit_id_madison_keyword_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."madison_keyword_audits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "madison_agent_jobs_requested_idx" ON "madison_agent_jobs" USING btree ("customer_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_campaign_scorecards_campaign_date_idx" ON "madison_campaign_scorecards" USING btree ("customer_id","campaign_id","date");--> statement-breakpoint
CREATE INDEX "madison_campaign_scorecards_date_idx" ON "madison_campaign_scorecards" USING btree ("customer_id","date" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_chat_events_session_seq_idx" ON "madison_chat_events" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "madison_chat_reports_session_idx" ON "madison_chat_reports" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "madison_chat_routines_name_idx" ON "madison_chat_routines" USING btree ("name");--> statement-breakpoint
CREATE INDEX "madison_chat_sessions_updated_idx" ON "madison_chat_sessions" USING btree ("updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_events_customer_at_idx" ON "madison_events" USING btree ("customer_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_feed_items_dedupe_idx" ON "madison_feed_items" USING btree ("customer_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "madison_feed_items_published_idx" ON "madison_feed_items" USING btree ("customer_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_feed_items_campaign_idx" ON "madison_feed_items" USING btree ("customer_id","campaign_id","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_finding_reviews_finding_idx" ON "madison_finding_reviews" USING btree ("finding_id","sweep_started_at" DESC NULLS LAST,"created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_finding_reviews_job_finding_idx" ON "madison_finding_reviews" USING btree ("job_id","finding_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_findings_live_key_idx" ON "madison_findings" USING btree ("customer_id","key") WHERE "madison_findings"."state" <> 'resolved';--> statement-breakpoint
CREATE INDEX "madison_findings_state_seen_idx" ON "madison_findings" USING btree ("customer_id","state","last_seen_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_spend_idx" ON "madison_keyword_audit_items" USING btree ("audit_id","kind","cost_micros" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_campaign_idx" ON "madison_keyword_audit_items" USING btree ("audit_id","campaign_id");--> statement-breakpoint
CREATE INDEX "madison_keyword_audit_items_verdict_idx" ON "madison_keyword_audit_items" USING btree ("audit_id","verdict");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_keyword_audits_week_idx" ON "madison_keyword_audits" USING btree ("customer_id","week_ending");--> statement-breakpoint
CREATE INDEX "madison_keyword_audits_recent_idx" ON "madison_keyword_audits" USING btree ("customer_id","week_ending" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "madison_proposal_inputs_external_idx" ON "madison_proposal_inputs" USING btree ("customer_id","source","external_id");--> statement-breakpoint
CREATE INDEX "madison_proposal_inputs_status_idx" ON "madison_proposal_inputs" USING btree ("customer_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_proposal_inputs_job_idx" ON "madison_proposal_inputs" USING btree ("used_by_job_id");--> statement-breakpoint
CREATE INDEX "madison_proposals_recent_idx" ON "madison_proposals" USING btree ("customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "madison_proposals_job_idx" ON "madison_proposals" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_search_intents_text_idx" ON "madison_search_intents" USING btree ("text");--> statement-breakpoint
CREATE INDEX "madison_sweeps_kind_started_idx" ON "madison_sweeps" USING btree ("kind","started_at" DESC NULLS LAST);