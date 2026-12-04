CREATE TABLE "ekklesia_core_installation_branding" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"logo_media_type" text,
	"logo_bytes" "bytea",
	"logo_digest" text,
	"logo_revision" bigint DEFAULT 0 NOT NULL,
	"sidebar" text DEFAULT 'name' NOT NULL,
	"sidebar_revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_installation_branding_singleton_check" CHECK ("ekklesia_core_installation_branding"."id" = 'singleton'),
	CONSTRAINT "ekklesia_core_installation_branding_logo_check" CHECK (("ekklesia_core_installation_branding"."logo_media_type" is null and "ekklesia_core_installation_branding"."logo_bytes" is null and "ekklesia_core_installation_branding"."logo_digest" is null) or ("ekklesia_core_installation_branding"."logo_media_type" is not null and "ekklesia_core_installation_branding"."logo_bytes" is not null and "ekklesia_core_installation_branding"."logo_digest" is not null and "ekklesia_core_installation_branding"."logo_media_type" in ('image/png', 'image/svg+xml') and octet_length("ekklesia_core_installation_branding"."logo_bytes") between 1 and 262144 and "ekklesia_core_installation_branding"."logo_digest" = encode(sha256("ekklesia_core_installation_branding"."logo_bytes"), 'hex'))),
	CONSTRAINT "ekklesia_core_installation_branding_sidebar_check" CHECK ("ekklesia_core_installation_branding"."sidebar" in ('name', 'logo', 'both', 'hidden')),
	CONSTRAINT "ekklesia_core_installation_branding_revision_check" CHECK ("ekklesia_core_installation_branding"."logo_revision" >= 0 and "ekklesia_core_installation_branding"."sidebar_revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_installation_identity" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"name" text,
	"name_revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_installation_identity_singleton_check" CHECK ("ekklesia_core_installation_identity"."id" = 'singleton'),
	CONSTRAINT "ekklesia_core_installation_identity_name_check" CHECK ("ekklesia_core_installation_identity"."name" is null or (char_length("ekklesia_core_installation_identity"."name") between 1 and 120 and "ekklesia_core_installation_identity"."name" = btrim("ekklesia_core_installation_identity"."name"))),
	CONSTRAINT "ekklesia_core_installation_identity_revision_check" CHECK ("ekklesia_core_installation_identity"."name_revision" >= 0)
);
--> statement-breakpoint
-- The church's name and the installation's branding start empty (ADR 0102 §9, ADR 0046): no name, no
-- logo, and the name in the sidebar, so a new or upgraded installation shows neutral wording until its
-- owner sets them. Each table holds exactly this one row: the runtime role reads and updates it and
-- never inserts or deletes one (core/src/database/privileges.ts).
INSERT INTO "ekklesia_core_installation_identity" ("id") VALUES ('singleton');
--> statement-breakpoint
INSERT INTO "ekklesia_core_installation_branding" ("id") VALUES ('singleton');
