-- Grant expiry changes (ADR 0076 §4, ADR 0091; Stage 2 plan, task 17a). Migration 0012's capture
-- function for grants, platform owners, and the bootstrap marker leaves a grant's change to a
-- `grant.create` or `grant.revoke` naming that grant. A changed expiry is neither, so it would be
-- recorded `database.change.unattributed`. This replaces the function with one that also accepts
-- `grant.expiry.change` naming the grant, for an update that changes the grant's expiry and nothing
-- else, and records the new digest. Everything else is 0012's, unchanged. The function's owner, grants (EXECUTE revoked from PUBLIC), and triggers are kept by
-- CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_capture_unattributed"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed record;
  row_key text;
  owner_id text;
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    IF TG_OP = 'DELETE' THEN
      changed := OLD;
    ELSE
      changed := NEW;
    END IF;
    -- The key column only, read by name so one function serves keys of every type.
    row_key := to_jsonb(changed) ->> (CASE TG_TABLE_NAME
      WHEN 'ekklesia_core_platform_owner' THEN 'user_id'
      ELSE 'id'
    END);
    IF TG_TABLE_NAME = 'ekklesia_core_grant' THEN
      IF ekklesia_core_security_audit_described(ARRAY['grant.create', 'grant.revoke'], row_key, NULL)
         OR (TG_OP = 'UPDATE'
             AND (to_jsonb(OLD) - 'expires_at') = (to_jsonb(NEW) - 'expires_at')
             AND ekklesia_core_security_audit_described(ARRAY['grant.expiry.change'], row_key, NULL))
      THEN
        RETURN NULL;
      END IF;
    ELSE
      owner_id := CASE TG_TABLE_NAME
        WHEN 'ekklesia_core_platform_owner' THEN row_key
        ELSE to_jsonb(changed) ->> 'consumed_for_user_id'
      END;
      IF owner_id IS NOT NULL AND ekklesia_core_security_audit_described(
           ARRAY['platform_owner.grant', 'platform_owner.revoke'], NULL, owner_id) THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;
  PERFORM ekklesia_core_security_audit_append(jsonb_build_object(
    'source', 'core', 'category', 'platform', 'action', 'database.change.unattributed',
    'actionVersion', 1, 'outcome', 'succeeded', 'retentionClass', 'administrative',
    'actor', jsonb_build_object('kind', 'database'),
    'metadata', jsonb_strip_nulls(jsonb_build_object(
      'table', TG_TABLE_NAME, 'operation', lower(TG_OP), 'key', row_key))));
  RETURN NULL;
END;
$$;

--> statement-breakpoint
-- The replaced function's digest (ADR 0080 §6, layer 2), as migrations 0016 and 0020 recorded
-- theirs: the digest table refuses every write but a migration's, which lifts its refusal for this
-- statement only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_capture_unattributed()'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_capture_unattributed()');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
