-- Dashboard mail's send gate (ADR 0107, D3). A Dashboard-configured mail document is usable only
-- when the newest applied mail change in this database names its revision; every send looks that up,
-- so it needs an index rather than a scan of the whole audit table. Additive only: one partial index
-- over Core's applied `settings.mail.update.result` records. No table, column, function, trigger,
-- grant, or record is changed.
CREATE INDEX "ekklesia_core_security_audit_mail_applied_idx" ON "ekklesia_core_security_audit" USING btree ("position") WHERE "ekklesia_core_security_audit"."source" = 'core' and "ekklesia_core_security_audit"."action" = 'settings.mail.update.result' and "ekklesia_core_security_audit"."outcome" = 'succeeded';