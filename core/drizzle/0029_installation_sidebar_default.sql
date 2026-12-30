-- A new installation's sidebar starts with the name and the icon (ADR 0144), where 0025 started it with
-- the name alone. Until the church sets its own, the product's name and icon stand in for them.
--
-- 0025 seeded the row, so a new installation, which applies both, is moved here. An installation that
-- already runs is moved only when nothing in its sidebar can change for a church that made it its own:
-- it has no name and no logo, and nobody has ever chosen what the sidebar shows (revision 0). Every
-- other installation keeps the choice it has.
ALTER TABLE "ekklesia_core_installation_branding" ALTER COLUMN "sidebar" SET DEFAULT 'both';--> statement-breakpoint
UPDATE "ekklesia_core_installation_branding"
SET "sidebar" = 'both'
WHERE "sidebar" = 'name'
  AND "sidebar_revision" = 0
  AND "logo_digest" IS NULL
  AND "compact_logo_digest" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "ekklesia_core_installation_identity" WHERE "name" IS NOT NULL
  );
