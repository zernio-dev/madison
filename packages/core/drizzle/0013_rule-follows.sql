CREATE TABLE "madison_rule_follows" (
	"customer_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"follows" boolean NOT NULL,
	"changed_by" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_rule_follows_workspace_id_customer_id_rule_id_pk" PRIMARY KEY("workspace_id","customer_id","rule_id")
);
