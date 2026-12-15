-- A password-reset link is stored only as a hash (ADR 0121). Better Auth now stores a reset row's
-- identifier as `reset-password-sha256:` and the hash of `reset-password:<token>`, never the token.
-- The capture trigger of migration 0012 (ADR 0080 §5) recognizes reset rows by their identifier, so it
-- now recognizes both forms and records exactly what it recorded before: the Account and the purpose,
-- never the identifier. A constraint trigger cannot be replaced in place, so it is dropped and created
-- again, in this migration's one transaction, with the same function, timing and deferral, and set
-- `ENABLE ALWAYS` again. Rows stored before this migration are left as they are: they work until they
-- expire, within the hour, and Better Auth's own sweep removes them. No table, column, function,
-- grant, or record is changed.
DROP TRIGGER "ekklesia_core_verification_audit_capture" ON "ekklesia_core_verification";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_verification_audit_capture" AFTER INSERT ON "ekklesia_core_verification"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%' OR NEW.identifier LIKE 'reset-password-sha256:%')
  EXECUTE FUNCTION "ekklesia_core_security_audit_capture_verification"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_verification" ENABLE ALWAYS TRIGGER "ekklesia_core_verification_audit_capture";
