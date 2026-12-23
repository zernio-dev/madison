CREATE TABLE "madison_own_rules" (
	"customer_id" text NOT NULL,
	"rule_checks" jsonb NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_own_rules_workspace_id_customer_id_pk" PRIMARY KEY("workspace_id","customer_id")
);
