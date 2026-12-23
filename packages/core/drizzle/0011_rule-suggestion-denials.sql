CREATE TABLE "madison_rule_suggestion_denials" (
	"customer_id" text NOT NULL,
	"key" text NOT NULL,
	"denied_by" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_rule_suggestion_denials_workspace_id_customer_id_key_pk" PRIMARY KEY("workspace_id","customer_id","key")
);
