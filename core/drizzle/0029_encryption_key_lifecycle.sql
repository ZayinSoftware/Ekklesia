CREATE TABLE "ekklesia_core_destroyed_key" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"key_id" uuid,
	"entry" text NOT NULL,
	CONSTRAINT "ekklesia_core_destroyed_key_entry_check" CHECK ("ekklesia_core_destroyed_key"."seq" >= 1 and char_length("ekklesia_core_destroyed_key"."entry") between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_key_destruction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token" text,
	"sealed_target" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"held_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"keys_destroyed" integer,
	CONSTRAINT "ekklesia_core_key_destruction_sealed_check" CHECK (("ekklesia_core_key_destruction"."token" is not null or "ekklesia_core_key_destruction"."completed_at" is not null) and ("ekklesia_core_key_destruction"."sealed_target" is null) = ("ekklesia_core_key_destruction"."completed_at" is not null) and ("ekklesia_core_key_destruction"."token" is null or "ekklesia_core_key_destruction"."token" like 'ekt1.%') and ("ekklesia_core_key_destruction"."sealed_target" is null or "ekklesia_core_key_destruction"."sealed_target" like 'ekx1.%')),
	CONSTRAINT "ekklesia_core_key_destruction_state_check" CHECK (("ekklesia_core_key_destruction"."keys_destroyed" is not null) = ("ekklesia_core_key_destruction"."completed_at" is not null) and coalesce("ekklesia_core_key_destruction"."keys_destroyed", 0) >= 0 and ("ekklesia_core_key_destruction"."decided_at" is null or "ekklesia_core_key_destruction"."held_at" is null) and ("ekklesia_core_key_destruction"."completed_at" is null or "ekklesia_core_key_destruction"."decided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_reencryption_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"domain" text NOT NULL,
	"data_class" text NOT NULL,
	"field_id" text NOT NULL,
	"position" text,
	"examined" bigint DEFAULT 0 NOT NULL,
	"reencrypted" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ekklesia_core_reencryption_job_counts_check" CHECK ("ekklesia_core_reencryption_job"."reencrypted" between 0 and "ekklesia_core_reencryption_job"."examined" and ("ekklesia_core_reencryption_job"."completed_at" is null or "ekklesia_core_reencryption_job"."position" is null))
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" DROP CONSTRAINT "ekklesia_core_key_shape_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" DROP CONSTRAINT "ekklesia_core_key_algorithm_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" DROP CONSTRAINT "ekklesia_core_key_state_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" DROP CONSTRAINT "ekklesia_core_key_uses_check";--> statement-breakpoint
DROP INDEX "ekklesia_core_key_version_uidx";--> statement-breakpoint
DROP INDEX "ekklesia_core_key_active_uidx";--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "subject_type" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "subject_id" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "record_id" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "field_id" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "destroying_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD COLUMN "destroyed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "ekklesia_core_destroyed_key_key_idx" ON "ekklesia_core_destroyed_key" USING btree ("key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_destruction_token_uidx" ON "ekklesia_core_key_destruction" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_reencryption_job_running_uidx" ON "ekklesia_core_reencryption_job" USING btree ("owner","domain","data_class","field_id") WHERE "ekklesia_core_reencryption_job"."completed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_subject_active_uidx" ON "ekklesia_core_key" USING btree ("owner","domain","data_class","subject_type","subject_id") WHERE "ekklesia_core_key"."purpose" = 'subject' and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_record_active_uidx" ON "ekklesia_core_key" USING btree ("purpose","owner","domain","data_class","record_id") WHERE "ekklesia_core_key"."purpose" in ('record', 'object') and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_lookup_active_uidx" ON "ekklesia_core_key" USING btree ("owner","domain","data_class","field_id") WHERE "ekklesia_core_key"."purpose" = 'lookup' and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
CREATE INDEX "ekklesia_core_key_subject_idx" ON "ekklesia_core_key" USING btree ("owner","domain","data_class","subject_type","subject_id") WHERE "ekklesia_core_key"."subject_id" is not null;--> statement-breakpoint
CREATE INDEX "ekklesia_core_key_record_idx" ON "ekklesia_core_key" USING btree ("owner","domain","data_class","record_id") WHERE "ekklesia_core_key"."record_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_version_uidx" ON "ekklesia_core_key" USING btree ("purpose","owner","domain","data_class","version") WHERE "ekklesia_core_key"."purpose" in ('domain', 'data');--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_active_uidx" ON "ekklesia_core_key" USING btree ("purpose","owner","domain","data_class") WHERE "ekklesia_core_key"."purpose" in ('domain', 'data') and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_reference_check" CHECK (("ekklesia_core_key"."subject_type" is null) = ("ekklesia_core_key"."subject_id" is null) and ("ekklesia_core_key"."subject_id" is null or ("ekklesia_core_key"."purpose" in ('subject', 'record', 'object') and "ekklesia_core_key"."state" <> 'destroyed')) and ("ekklesia_core_key"."subject_id" is not null or "ekklesia_core_key"."purpose" <> 'subject' or "ekklesia_core_key"."state" = 'destroyed') and ("ekklesia_core_key"."record_id" is not null) = ("ekklesia_core_key"."purpose" in ('record', 'object') and "ekklesia_core_key"."state" <> 'destroyed') and ("ekklesia_core_key"."field_id" is not null) = ("ekklesia_core_key"."purpose" = 'lookup'));--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_reference_text_check" CHECK (("ekklesia_core_key"."subject_type" is null or ("ekklesia_core_key"."subject_type" ~ '^[a-z][a-z0-9-]*$' and char_length("ekklesia_core_key"."subject_type") <= 50)) and ("ekklesia_core_key"."subject_id" is null or char_length("ekklesia_core_key"."subject_id") between 1 and 200) and ("ekklesia_core_key"."record_id" is null or char_length("ekklesia_core_key"."record_id") between 1 and 200) and ("ekklesia_core_key"."field_id" is null or ("ekklesia_core_key"."field_id" ~ '^[a-z][a-z0-9-]*([.][a-z][a-z0-9-]*)*$' and char_length("ekklesia_core_key"."field_id") <= 100)));--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_destroying_check" CHECK ("ekklesia_core_key"."destroying_at" is null or ("ekklesia_core_key"."purpose" in ('subject', 'record', 'object') and "ekklesia_core_key"."state" <> 'destroyed'));--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_shape_check" CHECK (("ekklesia_core_key"."purpose" = 'root' and "ekklesia_core_key"."owner" is null and "ekklesia_core_key"."domain" is null and "ekklesia_core_key"."data_class" is null and "ekklesia_core_key"."wrapped_by" is null and "ekklesia_core_key"."wrapped_key" is null and "ekklesia_core_key"."check_value" is null and "ekklesia_core_key"."provider" is not null and "ekklesia_core_key"."fingerprint" is not null and "ekklesia_core_key"."state" <> 'destroyed') or ("ekklesia_core_key"."purpose" in ('domain', 'data', 'subject', 'record', 'object', 'lookup') and "ekklesia_core_key"."owner" is not null and "ekklesia_core_key"."domain" is not null and "ekklesia_core_key"."data_class" is not null and "ekklesia_core_key"."wrapped_by" is not null and ("ekklesia_core_key"."wrapped_key" is not null) = ("ekklesia_core_key"."state" <> 'destroyed') and ("ekklesia_core_key"."check_value" is not null) = ("ekklesia_core_key"."purpose" = 'domain' and "ekklesia_core_key"."state" <> 'destroyed') and "ekklesia_core_key"."provider" is null and "ekklesia_core_key"."fingerprint" is null));--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_algorithm_check" CHECK ("ekklesia_core_key"."algorithm" = case when "ekklesia_core_key"."purpose" = 'lookup' then 'hmac-sha-256' else 'aes-256-gcm' end);--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_state_check" CHECK (("ekklesia_core_key"."state" = 'active' and "ekklesia_core_key"."retired_at" is null and "ekklesia_core_key"."destroyed_at" is null) or ("ekklesia_core_key"."state" = 'retired' and "ekklesia_core_key"."retired_at" is not null and "ekklesia_core_key"."destroyed_at" is null) or ("ekklesia_core_key"."state" = 'destroyed' and "ekklesia_core_key"."destroyed_at" is not null));--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_uses_check" CHECK ("ekklesia_core_key"."uses_reserved" between 0 and 1073741824 and ("ekklesia_core_key"."purpose" in ('data', 'subject', 'record', 'object') or "ekklesia_core_key"."uses_reserved" = 0));--> statement-breakpoint
-- ANALYZE copies sample values of every column into PostgreSQL's own statistics, which only a superuser
-- can clear, and which a physical copy of the database contains. So it takes none of what destroying a
-- key has to end: the wrapped keys, whose they were, and what waits to be destroyed. No plan needs
-- them: each of these is only ever looked up whole, through an index.
ALTER TABLE "ekklesia_core_key" ALTER COLUMN "wrapped_key" SET STATISTICS 0, ALTER COLUMN "check_value" SET STATISTICS 0, ALTER COLUMN "subject_id" SET STATISTICS 0, ALTER COLUMN "record_id" SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE "ekklesia_core_key_destruction" ALTER COLUMN "token" SET STATISTICS 0, ALTER COLUMN "sealed_target" SET STATISTICS 0;
