-- The church's time zone (ADR 0142): where the church is, as an IANA name, beside its name in the one
-- row migration 0025 seeded. Null until the owner chooses one in Settings; nothing guesses it, here or
-- later, so an upgraded installation starts with none. It has a revision of its own, so a change to it
-- and a change to the name never refuse or overwrite each other. Additive only: two columns and their
-- checks. The runtime role may already read and change the row in place.
ALTER TABLE "ekklesia_core_installation_identity" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_installation_identity" ADD COLUMN "time_zone_revision" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ekklesia_core_installation_identity" ADD CONSTRAINT "ekklesia_core_installation_identity_time_zone_check" CHECK ("ekklesia_core_installation_identity"."time_zone" is null or char_length("ekklesia_core_installation_identity"."time_zone") between 1 and 64);--> statement-breakpoint
ALTER TABLE "ekklesia_core_installation_identity" ADD CONSTRAINT "ekklesia_core_installation_identity_time_zone_revision_check" CHECK ("ekklesia_core_installation_identity"."time_zone_revision" >= 0);