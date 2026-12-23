CREATE TABLE "madison_secrets" (
	"name" text NOT NULL,
	"sealed" text NOT NULL,
	"last4" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "madison_secrets_workspace_id_name_pk" PRIMARY KEY("workspace_id","name")
);
