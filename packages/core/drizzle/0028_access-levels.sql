ALTER TABLE "madison_invites" DROP CONSTRAINT "madison_invites_role_check";--> statement-breakpoint
ALTER TABLE "madison_members" DROP CONSTRAINT "madison_members_role_check";--> statement-breakpoint
ALTER TABLE "madison_invites" ADD CONSTRAINT "madison_invites_role_check" CHECK ("madison_invites"."role" in ('owner', 'admin', 'member', 'approver', 'viewer'));--> statement-breakpoint
ALTER TABLE "madison_members" ADD CONSTRAINT "madison_members_role_check" CHECK ("madison_members"."role" in ('owner', 'admin', 'member', 'approver', 'viewer'));