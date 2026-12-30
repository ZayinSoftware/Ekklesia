CREATE TABLE "ekklesia_core_encryption_setup" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"recovery_kit_copies" integer DEFAULT 0 NOT NULL,
	"key_set_backup_recorded_at" timestamp with time zone,
	"signing_key_recorded_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_encryption_setup_singleton_check" CHECK ("ekklesia_core_encryption_setup"."id" = 'singleton'),
	CONSTRAINT "ekklesia_core_encryption_setup_copies_check" CHECK ("ekklesia_core_encryption_setup"."recovery_kit_copies" >= 0),
	CONSTRAINT "ekklesia_core_encryption_setup_activation_check" CHECK ("ekklesia_core_encryption_setup"."activated_at" is null or ("ekklesia_core_encryption_setup"."recovery_kit_copies" >= 2 and "ekklesia_core_encryption_setup"."key_set_backup_recorded_at" is not null and "ekklesia_core_encryption_setup"."signing_key_recorded_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_key" (
	"id" uuid PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"owner" text,
	"domain" text,
	"data_class" text,
	"version" integer NOT NULL,
	"algorithm" text NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"wrapped_by" uuid,
	"wrapped_key" text,
	"check_value" text,
	"provider" text,
	"fingerprint" text,
	"uses_reserved" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "ekklesia_core_key_shape_check" CHECK (("ekklesia_core_key"."purpose" = 'root' and "ekklesia_core_key"."owner" is null and "ekklesia_core_key"."domain" is null and "ekklesia_core_key"."data_class" is null and "ekklesia_core_key"."wrapped_by" is null and "ekklesia_core_key"."wrapped_key" is null and "ekklesia_core_key"."check_value" is null and "ekklesia_core_key"."provider" is not null and "ekklesia_core_key"."fingerprint" is not null) or ("ekklesia_core_key"."purpose" in ('domain', 'data') and "ekklesia_core_key"."owner" is not null and "ekklesia_core_key"."domain" is not null and "ekklesia_core_key"."data_class" is not null and "ekklesia_core_key"."wrapped_by" is not null and "ekklesia_core_key"."wrapped_key" is not null and ("ekklesia_core_key"."check_value" is not null) = ("ekklesia_core_key"."purpose" = 'domain') and "ekklesia_core_key"."provider" is null and "ekklesia_core_key"."fingerprint" is null)),
	CONSTRAINT "ekklesia_core_key_domain_check" CHECK ("ekklesia_core_key"."purpose" = 'root' or ("ekklesia_core_key"."owner" ~ '^(core|module:[a-z][a-z0-9-]*)$' and "ekklesia_core_key"."domain" ~ '^[a-z][a-z0-9-]*([.][a-z][a-z0-9-]*)*$' and char_length("ekklesia_core_key"."domain") <= 100 and "ekklesia_core_key"."data_class" in ('personal', 'sensitive', 'safeguarding'))),
	CONSTRAINT "ekklesia_core_key_material_check" CHECK (("ekklesia_core_key"."wrapped_key" is null or "ekklesia_core_key"."wrapped_key" ~ '^ekw1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{64}$') and ("ekklesia_core_key"."check_value" is null or "ekklesia_core_key"."check_value" ~ '^ekw1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') and ("ekklesia_core_key"."fingerprint" is null or "ekklesia_core_key"."fingerprint" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "ekklesia_core_key_provider_check" CHECK (coalesce("ekklesia_core_key"."provider", 'local') = 'local'),
	CONSTRAINT "ekklesia_core_key_algorithm_check" CHECK ("ekklesia_core_key"."algorithm" = 'aes-256-gcm'),
	CONSTRAINT "ekklesia_core_key_version_check" CHECK ("ekklesia_core_key"."version" >= 1),
	CONSTRAINT "ekklesia_core_key_state_check" CHECK (("ekklesia_core_key"."state" = 'active' and "ekklesia_core_key"."retired_at" is null) or ("ekklesia_core_key"."state" = 'retired' and "ekklesia_core_key"."retired_at" is not null)),
	CONSTRAINT "ekklesia_core_key_uses_check" CHECK ("ekklesia_core_key"."uses_reserved" between 0 and 1073741824 and ("ekklesia_core_key"."purpose" = 'data' or "ekklesia_core_key"."uses_reserved" = 0))
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_key" ADD CONSTRAINT "ekklesia_core_key_wrapped_by_ekklesia_core_key_id_fk" FOREIGN KEY ("wrapped_by") REFERENCES "public"."ekklesia_core_key"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_version_uidx" ON "ekklesia_core_key" USING btree ("purpose","owner","domain","data_class","version") WHERE "ekklesia_core_key"."purpose" <> 'root';--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_active_uidx" ON "ekklesia_core_key" USING btree ("purpose","owner","domain","data_class") WHERE "ekklesia_core_key"."purpose" <> 'root' and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_root_version_uidx" ON "ekklesia_core_key" USING btree ("version") WHERE "ekklesia_core_key"."purpose" = 'root';--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_key_root_active_uidx" ON "ekklesia_core_key" USING btree ("purpose") WHERE "ekklesia_core_key"."purpose" = 'root' and "ekklesia_core_key"."state" = 'active';--> statement-breakpoint
CREATE INDEX "ekklesia_core_key_wrapped_by_idx" ON "ekklesia_core_key" USING btree ("wrapped_by");