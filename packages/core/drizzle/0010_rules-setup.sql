CREATE TABLE "madison_rules_setup" (
	"customer_id" text NOT NULL,
	"platform" text NOT NULL,
	"state" text NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"made" integer,
	"problem" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_rules_setup_workspace_id_customer_id_pk" PRIMARY KEY("workspace_id","customer_id")
);
