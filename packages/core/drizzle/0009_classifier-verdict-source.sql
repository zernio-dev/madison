-- ZERNIO-4825: the intent classifier had an internal name, and `verdict_source` stored it. It now stores `classifier`. drizzle-kit
-- wrote the two ALTER statements; the UPDATE between them is added by hand, so that the rows that hold the old name are renamed
-- while no check stands. Drizzle runs the file in one transaction. A database with no such rows changes nothing else.
ALTER TABLE "madison_keyword_audit_items" DROP CONSTRAINT "madison_keyword_audit_items_verdict_source_check";--> statement-breakpoint
UPDATE "madison_keyword_audit_items" SET "verdict_source" = 'classifier' WHERE "verdict_source" = 'jev';--> statement-breakpoint
ALTER TABLE "madison_keyword_audit_items" ADD CONSTRAINT "madison_keyword_audit_items_verdict_source_check" CHECK ("madison_keyword_audit_items"."verdict_source" in ('classifier','madison'));
