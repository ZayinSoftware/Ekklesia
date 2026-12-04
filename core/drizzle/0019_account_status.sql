CREATE TABLE "ekklesia_core_account_status" (
	"user_id" text PRIMARY KEY NOT NULL,
	"deactivated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_account_status" ADD CONSTRAINT "ekklesia_core_account_status_user_id_ekklesia_core_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."ekklesia_core_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Account status events (ADR 0075 §4, ADR 0085 §2, ADR 0088 §5): a row is a deactivated Account, so
-- inserting one is `core.account.deactivated`, and deleting one while the Account still exists is
-- `core.account.reactivated`. Deleting one because the Account itself is being deleted (the foreign
-- key's cascade: the user row is already gone) appends nothing, since the user table's own trigger
-- appends `core.account.deleted`. An update that changes the Account is refused; any other update
-- changes no status and appends nothing. Built exactly as `ekklesia_core_event_capture_user`: a
-- definer that refuses any other table, trigger, timing, or level, with restore check A embedded and
-- the stream head's lock taken by its upsert.
CREATE FUNCTION "ekklesia_core_event_capture_account_status"() RETURNS trigger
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

  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128
     OR account_id ~ '^[[:space:]]' OR account_id ~ '[[:space:]]$' THEN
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
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_capture_account_status() FROM PUBLIC;
--> statement-breakpoint
-- The status table in the security audit (ADR 0080 §5, ADR 0088 §6): any change no service record
-- describes, by the table, the operation, and the Account; never a column value. A deactivation is
-- named by `account.deactivated` for that Account, a reactivation by `account.reactivated`, and
-- nothing else names either (ADR 0087 §4's exact attribution). A row the Account's own deletion
-- removes is covered by `account.deleted`. No service updates a row.
CREATE FUNCTION "ekklesia_core_security_audit_capture_account_status"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed jsonb;
  row_key text;
  entries jsonb;
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    IF TG_OP = 'DELETE' THEN
      changed := to_jsonb(OLD);
    ELSE
      changed := to_jsonb(NEW);
    END IF;
    row_key := changed ->> 'user_id';
    entries := CASE WHEN ekklesia_core_security_audit_attributed()
      THEN coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb
      ELSE '[]'::jsonb END;
    IF TG_OP = 'INSERT' AND entries @> jsonb_build_array(jsonb_build_object(
         'action', 'account.deactivated', 'target', row_key, 'subject', row_key)) THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN
      IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_user" AS u WHERE u.id = row_key) THEN
        RETURN NULL;
      END IF;
      IF entries @> jsonb_build_array(jsonb_build_object(
           'action', 'account.reactivated', 'target', row_key, 'subject', row_key)) THEN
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
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_account_status() FROM PUBLIC;
--> statement-breakpoint
-- No session for a deactivated Account, even one created concurrently with its deactivation (ADR
-- 0088 §4). The Account's user row is locked first, in its own statement: a deactivation holding it
-- `FOR UPDATE` makes this wait, and the status read that follows, a new statement under READ
-- COMMITTED, sees what that deactivation committed. A deactivation that comes second waits for this
-- insert's transaction, then deletes the session it created. The refusal raises SQLSTATE EKD01, which
-- nothing else raises, so the identity runtime can answer it as the same 403 as its session hook. A
-- definer, so that the refusal never depends on the inserting role's privileges: a provisioning that
-- revoked the runtime role's SELECT on account status would otherwise fail every sign-in.
CREATE FUNCTION "ekklesia_core_account_refuse_deactivated_session"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_RELID IS DISTINCT FROM 'public.ekklesia_core_session'::regclass
     OR TG_NAME IS DISTINCT FROM 'ekklesia_core_session_refuse_deactivated'
     OR TG_WHEN IS DISTINCT FROM 'BEFORE'
     OR TG_LEVEL IS DISTINCT FROM 'ROW'
     OR TG_OP IS DISTINCT FROM 'INSERT' THEN
    RAISE EXCEPTION 'ekklesia identity: the session refusal runs only as Core''s own trigger on the session table';
  END IF;
  -- Only READ COMMITTED gives the status read below a view that includes a deactivation this
  -- insert waited for; under REPEATABLE READ or SERIALIZABLE it would read its older snapshot.
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'ekklesia identity: a session is created only under READ COMMITTED';
  END IF;
  PERFORM 1 FROM "public"."ekklesia_core_user" AS u WHERE u.id = NEW.user_id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_account_status" AS s WHERE s.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'ekklesia identity: a deactivated Account cannot hold a session'
      USING ERRCODE = 'EKD01';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_account_refuse_deactivated_session() FROM PUBLIC;
--> statement-breakpoint
-- A deactivated Account holds no session, however its status row was written (ADR 0088 §4): the
-- operator's command ends them itself, and this ends any a direct write would leave. It takes the
-- Account's user row `FOR UPDATE` first, exactly as the command does: that conflicts with the
-- `FOR KEY SHARE` the session refusal takes, so a session insert in flight is waited for and then
-- deleted here, and one that comes after waits for this transaction and is then refused. The foreign
-- key's own check takes only `FOR KEY SHARE`, which would not wait. Only `READ COMMITTED` gives the
-- statement after the wait a fresh view (ADR 0088 §4), so any other isolation is refused. Only the
-- owner role writes status, so this runs as the owner.
CREATE FUNCTION "ekklesia_core_account_end_sessions"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_RELID IS DISTINCT FROM 'public.ekklesia_core_account_status'::regclass
     OR TG_NAME IS DISTINCT FROM 'ekklesia_core_account_status_end_sessions'
     OR TG_WHEN IS DISTINCT FROM 'AFTER'
     OR TG_LEVEL IS DISTINCT FROM 'ROW'
     OR TG_OP IS DISTINCT FROM 'INSERT' THEN
    RAISE EXCEPTION 'ekklesia identity: sessions are ended only by Core''s own trigger on account status';
  END IF;
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'ekklesia identity: an Account''s status changes only under READ COMMITTED';
  END IF;
  PERFORM 1 FROM "public"."ekklesia_core_user" AS u WHERE u.id = NEW.user_id FOR UPDATE;
  DELETE FROM "public"."ekklesia_core_session" WHERE "user_id" = NEW.user_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_account_end_sessions() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_account_status_event_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_account_status" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_event_capture_account_status"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_account_status_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_account_status" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_account_status_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_account_status"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_account_status"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_session_refuse_deactivated" BEFORE INSERT ON "ekklesia_core_session" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_account_refuse_deactivated_session"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_account_status_end_sessions" AFTER INSERT ON "ekklesia_core_account_status" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_account_end_sessions"();
--> statement-breakpoint
-- Every trigger fires in every session, including one that sets `session_replication_role = replica`
-- (ADR 0080 §6, ADR 0085 §2.6).
ALTER TABLE "ekklesia_core_account_status" ENABLE ALWAYS TRIGGER "ekklesia_core_account_status_event_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_account_status" ENABLE ALWAYS TRIGGER "ekklesia_core_account_status_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_account_status" ENABLE ALWAYS TRIGGER "ekklesia_core_account_status_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_session" ENABLE ALWAYS TRIGGER "ekklesia_core_session_refuse_deactivated";--> statement-breakpoint
ALTER TABLE "ekklesia_core_account_status" ENABLE ALWAYS TRIGGER "ekklesia_core_account_status_end_sessions";
--> statement-breakpoint
-- The new functions' digests, recorded as migrations 0012, 0013, 0015, 0017, and 0018 recorded theirs
-- (ADR 0080 §6, layer 2). The digest table refuses writes, so its refusal is lifted for this insert.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_event_capture_account_status()'), ('ekklesia_core_security_audit_capture_account_status()'), ('ekklesia_core_account_refuse_deactivated_session()'), ('ekklesia_core_account_end_sessions()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
