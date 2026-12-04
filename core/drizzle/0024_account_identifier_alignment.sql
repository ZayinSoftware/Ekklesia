-- Account identifiers in the database (ADR 0100 §8; #273, step 273e). One migration, two changes,
-- in a UTF-8 database only.
--
-- 1. The creation rule (ADR 0100 §3). A new `BEFORE INSERT` row trigger on the Account table refuses a
--    new identifier unless it is a letter or digit, then up to 127 letters, digits, `_`, or `-`. Its
--    function writes out every permitted character and compares in the "C" collation, with no
--    character class and no range, so the rule is the same whatever the database's locale. It fires
--    on `INSERT` only: no existing row is checked or rewritten, and an existing Account's updates and
--    deletion are untouched. Migration 0013's `BEFORE UPDATE` trigger already refuses any change of an
--    identifier, so the rule can't be avoided by inserting one identifier and changing it to another.
--    It holds for every role, a direct-SQL import included.
-- 2. The capture checks reconciled (ADR 0100 §8). The event-capture functions of migrations 0013 and
--    0019 are replaced with only their identifier condition changed: from 1 to 128 characters with no
--    `[[:space:]]` at either end, a class that depends on the database's locale, to the identifier
--    contract, 1 to 128 code points. In a UTF-8 database `length()` counts code points, and text holds
--    no U+0000 and no lone surrogate, so the condition needs nothing more. The rest of each function is
--    its released text byte for byte, its comments included (a test compares them). A valid identifier
--    the locale's class refused can again be changed, deleted, deactivated, and reactivated; an empty
--    one, or one over 128 code points, is still refused.
--
-- A database whose encoding isn't UTF8 is refused first, before either change, and the migration run
-- changes nothing: a SQL_ASCII database counts bytes and holds any bytes. Core never converts an
-- encoding; Doctor's `postgresql.encoding` reports such a database (ADR 0100 §8).
--
-- `CREATE OR REPLACE` keeps each function's owner, its grants (no `EXECUTE` for any role), and its
-- triggers; each header restates its `SECURITY DEFINER` and fixed search path exactly. The new
-- function grants `EXECUTE` to no role. All three digests are recorded. No Account, event, stream,
-- delivery state, or audit record is changed.
DO $$
BEGIN
  IF pg_catalog.getdatabaseencoding() <> 'UTF8' THEN
    RAISE EXCEPTION 'ekklesia accounts: this database''s encoding is %, not UTF8, so migration 0024 changes nothing. Core never converts an encoding: move the data into a new database created as UTF8, with a reviewed backup and restore, then apply the migrations there.', pg_catalog.getdatabaseencoding();
  END IF;
END;
$$;
--> statement-breakpoint
-- The creation rule (ADR 0100 §3).
CREATE FUNCTION "ekklesia_core_account_identifier_creation_rule"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- A letter or digit, then up to 127 letters, digits, `_`, or `-`: each character written out, `-`
  -- last so that it is never a range, compared in the "C" collation.
  IF NEW.id IS NULL
     OR NOT (NEW.id COLLATE "C" ~ '^[ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789][ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-]{0,127}$') THEN
    RAISE EXCEPTION 'ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_account_identifier_creation_rule() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_user_identifier_creation_rule" BEFORE INSERT ON "ekklesia_core_user" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_account_identifier_creation_rule"();
--> statement-breakpoint
-- It fires in every session, including one that sets `session_replication_role = replica`, as every
-- other Core trigger does (ADR 0085 §2.6).
ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_identifier_creation_rule";
--> statement-breakpoint
-- Migration 0013's capture function, with only its identifier condition changed.
CREATE OR REPLACE FUNCTION "ekklesia_core_event_capture_user"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account_id text;
  event_type text;
  payload jsonb;
  changed text[] := ARRAY[]::text[];
  stream_name text;
  appended_version bigint;
  latest_snapshot pg_snapshot;
BEGIN
  IF TG_RELID IS DISTINCT FROM 'public.ekklesia_core_user'::regclass
     OR TG_NAME IS DISTINCT FROM 'ekklesia_core_user_event_capture'
     OR TG_WHEN IS DISTINCT FROM 'AFTER'
     OR TG_LEVEL IS DISTINCT FROM 'ROW'
     OR TG_OP NOT IN ('INSERT', 'UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'ekklesia event log: account events are captured only by Core''s own trigger on its Account table';
  END IF;

  IF TG_OP = 'INSERT' THEN
    account_id := NEW.id;
    event_type := 'core.account.created';
    payload := jsonb_build_object('accountId', account_id);
  ELSIF TG_OP = 'DELETE' THEN
    account_id := OLD.id;
    event_type := 'core.account.deleted';
    payload := jsonb_build_object('accountId', account_id);
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'ekklesia event log: an Account''s identifier never changes';
    END IF;
    account_id := NEW.id;
    IF NEW.name IS DISTINCT FROM OLD.name THEN
      changed := changed || 'display-name'::text;
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      changed := changed || 'sign-in-email'::text;
    END IF;
    IF NEW.email_verified IS DISTINCT FROM OLD.email_verified THEN
      changed := changed || 'email-verification'::text;
    END IF;
    IF cardinality(changed) = 0 THEN
      RETURN NULL;
    END IF;
    event_type := 'core.account.identity-changed';
    payload := jsonb_build_object('accountId', account_id, 'changed', to_jsonb(changed));
  END IF;

  -- The version 1 schema: an EkklesiaUserId (1 to 128 characters, no surrounding whitespace), and
  -- exactly the fields of the type, nothing else.
  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'ekklesia event log: an Account identifier is not a valid account reference';
  END IF;
  IF NOT (
       (event_type IN ('core.account.created', 'core.account.deleted')
        AND payload = jsonb_build_object('accountId', account_id))
    OR (event_type = 'core.account.identity-changed'
        AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(payload) AS k) = ARRAY['accountId', 'changed']
        AND payload ->> 'accountId' = account_id
        AND jsonb_typeof(payload -> 'changed') = 'array'
        AND jsonb_array_length(payload -> 'changed') BETWEEN 1 AND 3
        AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(payload -> 'changed') AS c
               WHERE jsonb_typeof(c) <> 'string'
                  OR c #>> '{}' NOT IN ('display-name', 'sign-in-email', 'email-verification'))
        AND (SELECT count(DISTINCT c) FROM jsonb_array_elements_text(payload -> 'changed') AS c)
            = jsonb_array_length(payload -> 'changed'))
  ) THEN
    RAISE EXCEPTION 'ekklesia event log: an account event does not match its version 1 schema';
  END IF;

  -- Restore check A (ADR 0075 §3; core/src/events/restore.ts, RESTORE_CHECK_A_EXPRESSION).
  SELECT d.latest_snapshot INTO latest_snapshot
    FROM "public"."ekklesia_core_event_delivery" AS d WHERE d.id = 'singleton';
  -- Without the delivery row there is nothing to compare with and nowhere to record a restore, so
  -- the change is refused rather than appended unchecked. The row is never recreated here: that
  -- would discard its marker and counter. Check A itself never fails a change.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ekklesia event log: the delivery state is missing, so restore detection cannot run; Account changes are refused until it is restored';
  END IF;
  IF latest_snapshot IS NOT NULL AND pg_visible_in_snapshot(pg_current_xact_id(), latest_snapshot) THEN
    UPDATE "public"."ekklesia_core_event_delivery"
       SET restore_detected_at = clock_timestamp()
     WHERE id = 'singleton' AND restore_detected_at IS NULL;
  END IF;

  stream_name := 'account:' || account_id;
  INSERT INTO "public"."ekklesia_core_event_stream" AS h ("stream", "last_version")
  VALUES (stream_name, 1)
  ON CONFLICT ("stream") DO UPDATE SET "last_version" = h."last_version" + 1
  RETURNING h."last_version" INTO appended_version;

  INSERT INTO "public"."ekklesia_core_event" (
    "id", "stream", "stream_version", "xid", "type", "version", "occurred_at", "payload")
  VALUES (
    gen_random_uuid(), stream_name, appended_version, pg_current_xact_id(), event_type, 1, now(),
    payload);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Migration 0019's capture function, with only its identifier condition changed.
CREATE OR REPLACE FUNCTION "ekklesia_core_event_capture_account_status"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account_id text;
  event_type text;
  stream_name text;
  appended_version bigint;
  latest_snapshot pg_snapshot;
BEGIN
  IF TG_RELID IS DISTINCT FROM 'public.ekklesia_core_account_status'::regclass
     OR TG_NAME IS DISTINCT FROM 'ekklesia_core_account_status_event_capture'
     OR TG_WHEN IS DISTINCT FROM 'AFTER'
     OR TG_LEVEL IS DISTINCT FROM 'ROW'
     OR TG_OP NOT IN ('INSERT', 'UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'ekklesia event log: account events are captured only by Core''s own trigger on its Account table';
  END IF;

  IF TG_OP = 'INSERT' THEN
    account_id := NEW.user_id;
    event_type := 'core.account.deactivated';
  ELSIF TG_OP = 'DELETE' THEN
    account_id := OLD.user_id;
    IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_user" AS u WHERE u.id = OLD.user_id) THEN
      RETURN NULL;
    END IF;
    event_type := 'core.account.reactivated';
  ELSE
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'ekklesia event log: an Account''s identifier never changes';
    END IF;
    RETURN NULL;
  END IF;

  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'ekklesia event log: an Account identifier is not a valid account reference';
  END IF;

  -- Restore check A (ADR 0075 §3; core/src/events/restore.ts, RESTORE_CHECK_A_EXPRESSION).
  SELECT d.latest_snapshot INTO latest_snapshot
    FROM "public"."ekklesia_core_event_delivery" AS d WHERE d.id = 'singleton';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ekklesia event log: the delivery state is missing, so restore detection cannot run; Account changes are refused until it is restored';
  END IF;
  IF latest_snapshot IS NOT NULL AND pg_visible_in_snapshot(pg_current_xact_id(), latest_snapshot) THEN
    UPDATE "public"."ekklesia_core_event_delivery"
       SET restore_detected_at = clock_timestamp()
     WHERE id = 'singleton' AND restore_detected_at IS NULL;
  END IF;

  stream_name := 'account:' || account_id;
  INSERT INTO "public"."ekklesia_core_event_stream" AS h ("stream", "last_version")
  VALUES (stream_name, 1)
  ON CONFLICT ("stream") DO UPDATE SET "last_version" = h."last_version" + 1
  RETURNING h."last_version" INTO appended_version;

  INSERT INTO "public"."ekklesia_core_event" (
    "id", "stream", "stream_version", "xid", "type", "version", "occurred_at", "payload")
  VALUES (
    gen_random_uuid(), stream_name, appended_version, pg_current_xact_id(), event_type, 1, now(),
    jsonb_build_object('accountId', account_id));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The digests (ADR 0080 §6, layer 2), as migrations 0019 and 0023 recorded theirs: the new function's
-- inserted, and the two replaced functions' updated. The digest table refuses every write but a
-- migration's, which lifts its refusal for these statements only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_account_identifier_creation_rule()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_event_capture_user()'
   AND p.oid = to_regprocedure('ekklesia_core_event_capture_user()');
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_event_capture_account_status()'
   AND p.oid = to_regprocedure('ekklesia_core_event_capture_account_status()');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
