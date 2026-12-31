-- A session keeps only what a sign-in's audit record says about the client (ADR 0081 §1): the network,
-- and the browser and platform family. The API now writes those two into `ip_address` and
-- `user_agent`, and the capture trigger describes the client from that row, so the kind must describe
-- itself: without this, "Firefox on Linux" would be recorded as "Other browser on Linux". The network
-- function already does. For a user agent nothing changes. The same rule is `clientKindOf` in
-- core/src/audit/client.ts; a test holds the two equal.
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_client_kind"(agent text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN agent IS NULL OR btrim(agent) = '' THEN NULL
    WHEN agent ~ '^(Edge|Opera|Firefox|Chrome|Safari|Other browser) on (iOS|Android|ChromeOS|Windows|macOS|Linux|another platform)$' THEN agent
    ELSE
    (CASE
       WHEN agent ~ 'Edg(e|A|iOS)?/' THEN 'Edge'
       WHEN agent ~ '(OPR|Opera)/' THEN 'Opera'
       WHEN agent ~ '(Firefox|FxiOS)/' THEN 'Firefox'
       WHEN agent ~ '(Chrome|CriOS|Chromium)/' THEN 'Chrome'
       WHEN agent ~ 'Safari/' THEN 'Safari'
       ELSE 'Other browser'
     END)
    || ' on ' ||
    (CASE
       WHEN agent ~ '(iPhone|iPad|iPod)' THEN 'iOS'
       WHEN agent ~ 'Android' THEN 'Android'
       WHEN agent ~ 'CrOS' THEN 'ChromeOS'
       WHEN agent ~ 'Windows' THEN 'Windows'
       WHEN agent ~ 'Mac OS X|Macintosh' THEN 'macOS'
       WHEN agent ~ 'Linux' THEN 'Linux'
       ELSE 'another platform'
     END)
  END
$$;
--> statement-breakpoint
-- The replaced function's digest (ADR 0080 §6, layer 2), as migration 0016 recorded the append
-- function's: the digest table refuses every write but a migration's, which lifts its refusal for
-- this statement only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_client_kind(text)'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_client_kind(text)');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
-- The sessions already stored, reduced the same way. Better Auth extends a session that stays in use,
-- so one could otherwise keep its full address and user agent for as long as it is used. Nothing reads
-- the two columns back, no session ends, and a session update records nothing in the audit.
UPDATE "ekklesia_core_session"
   SET "ip_address" = ekklesia_core_security_audit_client_network("ip_address"),
       "user_agent" = ekklesia_core_security_audit_client_kind("user_agent");
