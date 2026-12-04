-- ADR 0080 slice 2 (Stage 2 implementation plan, task 9): table records. Additive only: functions and
-- triggers, no table or column. Better Auth's schema is untouched, so `identity:schema:validate` is
-- unaffected.
--
-- Every capture trigger is AFTER, DEFERRABLE INITIALLY DEFERRED, and ENABLE ALWAYS:
--   * after, and in the writing transaction, so only a committed change leaves a record, and a write
--     whose record cannot be written fails with it (ADR 0080 §1, the table path);
--   * deferred to commit, so a Core service that writes a covered table and then appends its own
--     service record has marked its transaction attributed, and listed the change that record
--     describes, by the time the trigger looks: exactly one record results (§5). Only a change the
--     list names is left to its service record; any other change in the same transaction is still
--     recorded here;
--   * always, so it also fires under `session_replication_role = replica` (§6).
-- No trigger copies a password or its hash, a token, a verification identifier, an email address, a
-- name, or any other column value beyond identifiers (§4, §5).
CREATE FUNCTION "ekklesia_core_security_audit_attributed"() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('ekklesia.audit_attributed', true) IS NOT DISTINCT FROM 'on'
$$;
--> statement-breakpoint
-- Whether a Core service record appended in this transaction describes this change (ADR 0080 §5):
-- one of `actions`, for this target and subject where given. The writer lists each record it
-- appends in the transaction-local `ekklesia.audit_described` (a JSON array); a trigger leaves to
-- the service only a change on that list. Attribution is per change, never per transaction.
CREATE FUNCTION "ekklesia_core_security_audit_described"(actions text[], target text, subject text)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT ekklesia_core_security_audit_attributed() AND EXISTS (
    SELECT 1
      FROM jsonb_array_elements(
             coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb
           ) AS entry
     WHERE entry ->> 'action' = ANY (actions)
       AND (target IS NULL OR entry ->> 'target' = target)
       AND (subject IS NULL OR entry ->> 'subject' = subject))
$$;
--> statement-breakpoint
-- The trusted client address (ADR 0017) cut to its IPv4 /24 or IPv6 /56 network; an IPv4-mapped IPv6
-- address counts as IPv4. Never the full address (ADR 0080 §2). The same rule is
-- `clientNetworkOf` in core/src/audit/client.ts.
CREATE FUNCTION "ekklesia_core_security_audit_client_network"(address text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  parsed inet;
BEGIN
  IF address IS NULL OR btrim(address) = '' THEN
    RETURN NULL;
  END IF;
  parsed := host(btrim(address)::inet)::inet;
  IF family(parsed) = 6 AND host(parsed) ~* '^::ffff:[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' THEN
    parsed := substring(host(parsed) from 8)::inet;
  END IF;
  IF family(parsed) = 4 THEN
    RETURN network(set_masklen(parsed, 24))::text;
  END IF;
  RETURN network(set_masklen(parsed, 56))::text;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A short browser and platform family from a user agent, never the header itself (ADR 0080 §2). The
-- same rule is `clientKindOf` in core/src/audit/client.ts; a test holds the two equal.
CREATE FUNCTION "ekklesia_core_security_audit_client_kind"(agent text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN agent IS NULL OR btrim(agent) = '' THEN NULL ELSE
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
-- `ekklesia_core_session` INSERT: `auth.signin`. A trigger cannot tell a Better Auth sign-in from a
-- row inserted by SQL; the record says only that a session came into existence (ADR 0080 §5). Session
-- updates (Better Auth's expiry refreshes) and deletions record nothing here.
CREATE FUNCTION "ekklesia_core_security_audit_capture_session"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ekklesia_core_security_audit_described(ARRAY['auth.signin'], NULL, NEW.user_id) THEN
    RETURN NULL;
  END IF;
  PERFORM ekklesia_core_security_audit_append(jsonb_build_object(
    'source', 'core', 'category', 'authentication', 'action', 'auth.signin', 'actionVersion', 1,
    'outcome', 'succeeded', 'retentionClass', 'routine',
    'actor', jsonb_build_object('kind', 'account', 'id', NEW.user_id),
    'actorSessionId', NEW.id,
    'target', jsonb_build_object('kind', 'account', 'id', NEW.user_id),
    'subjectAccountId', NEW.user_id,
    'clientNetwork', ekklesia_core_security_audit_client_network(NEW.ip_address),
    'clientKind', ekklesia_core_security_audit_client_kind(NEW.user_agent)));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- `ekklesia_core_account`: a sign-in method added or removed (its provider id only), or a password set
-- or changed. The password hash, the provider's account id, and every token stay where they are.
CREATE FUNCTION "ekklesia_core_security_audit_capture_account"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  subject text;
  action text;
  category text := 'account';
  metadata jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    subject := NEW.user_id;
    action := 'account.signin-method.add';
    metadata := jsonb_build_object('providerId', NEW.provider_id);
  ELSIF TG_OP = 'DELETE' THEN
    subject := OLD.user_id;
    action := 'account.signin-method.remove';
    metadata := jsonb_build_object('providerId', OLD.provider_id);
  ELSIF NEW.password IS DISTINCT FROM OLD.password THEN
    subject := NEW.user_id;
    action := 'auth.password.changed';
    category := 'authentication';
  ELSE
    RETURN NULL;
  END IF;
  IF ekklesia_core_security_audit_described(ARRAY[action], NULL, subject) THEN
    RETURN NULL;
  END IF;
  PERFORM ekklesia_core_security_audit_append(jsonb_build_object(
    'source', 'core', 'category', category, 'action', action, 'actionVersion', 1,
    'outcome', 'succeeded', 'retentionClass', 'administrative',
    'actor', jsonb_build_object('kind', 'database'),
    'target', jsonb_build_object('kind', 'account', 'id', subject),
    'subjectAccountId', subject, 'metadata', metadata));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- `ekklesia_core_user`: created, email changed (neither address copied), verified or unverified, or
-- deleted. Changes to the name, image, or `updated_at` record nothing.
CREATE FUNCTION "ekklesia_core_security_audit_capture_user"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  subject text := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
  record_base jsonb;
BEGIN
  record_base := jsonb_build_object(
    'source', 'core', 'actionVersion', 1, 'outcome', 'succeeded',
    'actor', jsonb_build_object('kind', 'database'),
    'target', jsonb_build_object('kind', 'account', 'id', subject),
    'subjectAccountId', subject);
  IF TG_OP = 'INSERT' THEN
    IF ekklesia_core_security_audit_described(ARRAY['account.created'], NULL, subject) THEN
      RETURN NULL;
    END IF;
    PERFORM ekklesia_core_security_audit_append(record_base || jsonb_build_object(
      'category', 'account', 'action', 'account.created', 'retentionClass', 'administrative',
      'metadata', jsonb_build_object('how', 'database')));
  ELSIF TG_OP = 'DELETE' THEN
    IF ekklesia_core_security_audit_described(ARRAY['account.deleted'], NULL, subject) THEN
      RETURN NULL;
    END IF;
    PERFORM ekklesia_core_security_audit_append(record_base || jsonb_build_object(
      'category', 'account', 'action', 'account.deleted', 'retentionClass', 'administrative'));
  ELSE
    IF NEW.email IS DISTINCT FROM OLD.email
       AND NOT ekklesia_core_security_audit_described(ARRAY['account.email.changed'], NULL, subject) THEN
      PERFORM ekklesia_core_security_audit_append(record_base || jsonb_build_object(
        'category', 'account', 'action', 'account.email.changed', 'retentionClass', 'administrative'));
    END IF;
    IF NEW.email_verified AND NOT OLD.email_verified
       AND NOT ekklesia_core_security_audit_described(ARRAY['auth.email.verified'], NULL, subject) THEN
      PERFORM ekklesia_core_security_audit_append(record_base || jsonb_build_object(
        'category', 'authentication', 'action', 'auth.email.verified', 'retentionClass', 'routine'));
    ELSIF OLD.email_verified AND NOT NEW.email_verified
       AND NOT ekklesia_core_security_audit_described(ARRAY['account.email.unverified'], NULL, subject) THEN
      PERFORM ekklesia_core_security_audit_append(record_base || jsonb_build_object(
        'category', 'account', 'action', 'account.email.unverified', 'retentionClass', 'administrative'));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- `ekklesia_core_verification` INSERT of a password-reset row: `auth.password.reset.request`, naming the
-- Account from the row's value. The identifier holds the reset token, and is never copied.
CREATE FUNCTION "ekklesia_core_security_audit_capture_verification"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ekklesia_core_security_audit_described(ARRAY['auth.password.reset.request'], NULL, NEW.value) THEN
    RETURN NULL;
  END IF;
  PERFORM ekklesia_core_security_audit_append(jsonb_build_object(
    'source', 'core', 'category', 'authentication', 'action', 'auth.password.reset.request',
    'actionVersion', 1, 'outcome', 'succeeded', 'retentionClass', 'routine',
    'actor', jsonb_build_object('kind', 'anonymous'),
    'target', jsonb_build_object('kind', 'account', 'id', NEW.value),
    'subjectAccountId', NEW.value));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The authorization tables: any change Core's own services did not make and record. The table, the
-- operation, and the row's key only; never a column value (ADR 0080 §5). A row change is left to its
-- service record only when that record names this row: a grant by its id (`grant.create`,
-- `grant.revoke`), an owner or the bootstrap marker by its Account (`platform_owner.grant`,
-- `platform_owner.revoke`). No service truncates, so a TRUNCATE is always recorded.
CREATE FUNCTION "ekklesia_core_security_audit_capture_unattributed"() RETURNS trigger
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
      IF ekklesia_core_security_audit_described(
           ARRAY['grant.create', 'grant.revoke'], row_key, NULL) THEN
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
CREATE CONSTRAINT TRIGGER "ekklesia_core_session_audit_capture" AFTER INSERT ON "ekklesia_core_session"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_session"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_account_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_account"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_account"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_user_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_user"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_user"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_verification_audit_capture" AFTER INSERT ON "ekklesia_core_verification"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%')
  EXECUTE FUNCTION "ekklesia_core_security_audit_capture_verification"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_grant_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_grant"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_grant_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_grant"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_platform_owner_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_platform_owner"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_platform_owner_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_platform_owner"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_platform_owner_bootstrap_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_platform_owner_bootstrap"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_platform_owner_bootstrap_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_platform_owner_bootstrap"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_unattributed"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_session" ENABLE ALWAYS TRIGGER "ekklesia_core_session_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_account" ENABLE ALWAYS TRIGGER "ekklesia_core_account_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_verification" ENABLE ALWAYS TRIGGER "ekklesia_core_verification_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_grant" ENABLE ALWAYS TRIGGER "ekklesia_core_grant_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_grant" ENABLE ALWAYS TRIGGER "ekklesia_core_grant_audit_capture_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_platform_owner" ENABLE ALWAYS TRIGGER "ekklesia_core_platform_owner_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_platform_owner" ENABLE ALWAYS TRIGGER "ekklesia_core_platform_owner_audit_capture_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_platform_owner_bootstrap" ENABLE ALWAYS TRIGGER "ekklesia_core_platform_owner_bootstrap_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_platform_owner_bootstrap" ENABLE ALWAYS TRIGGER "ekklesia_core_platform_owner_bootstrap_audit_capture_truncate";
--> statement-breakpoint
-- The new functions' digests, recorded as migration 0011 recorded its own (ADR 0080 §6, layer 2). The
-- digest table refuses writes, so its refusal is lifted for this one insert, inside this migration.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_security_audit_attributed()'), ('ekklesia_core_security_audit_described(text[],text,text)'), ('ekklesia_core_security_audit_client_network(text)'), ('ekklesia_core_security_audit_client_kind(text)'), ('ekklesia_core_security_audit_capture_session()'), ('ekklesia_core_security_audit_capture_account()'), ('ekklesia_core_security_audit_capture_user()'), ('ekklesia_core_security_audit_capture_verification()'), ('ekklesia_core_security_audit_capture_unattributed()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
