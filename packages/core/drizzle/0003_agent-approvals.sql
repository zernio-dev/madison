CREATE TABLE "madison_agent_approvals" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"session_id" char(24) NOT NULL,
	"tool_use_id" text NOT NULL,
	"tool_name" text NOT NULL,
	"input_hash" text NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "madison_agent_approvals_tool_use_idx" ON "madison_agent_approvals" USING btree ("workspace_id","session_id","tool_use_id");