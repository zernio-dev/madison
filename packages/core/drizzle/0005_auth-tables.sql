CREATE TABLE "madison_auth_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_auth_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_auth_users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "madison_auth_verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "madison_auth_accounts" ADD CONSTRAINT "madison_auth_accounts_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "madison_auth_sessions" ADD CONSTRAINT "madison_auth_sessions_user_id_madison_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."madison_auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "madison_auth_accounts_user_idx" ON "madison_auth_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_sessions_token_idx" ON "madison_auth_sessions" USING btree ("token");--> statement-breakpoint
CREATE INDEX "madison_auth_sessions_user_idx" ON "madison_auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "madison_auth_users_email_idx" ON "madison_auth_users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "madison_auth_verifications_identifier_idx" ON "madison_auth_verifications" USING btree ("identifier");