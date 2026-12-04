CREATE TABLE "ekklesia_core_event" (
	"position" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ekklesia_core_event_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" uuid NOT NULL,
	"stream" text COLLATE "C" NOT NULL,
	"stream_version" bigint NOT NULL,
	"xid" "xid8" NOT NULL,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"occurred_at" timestamp (6) with time zone NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "ekklesia_core_event_stream_version_check" CHECK ("ekklesia_core_event"."stream_version" >= 1),
	CONSTRAINT "ekklesia_core_event_stream_check" CHECK ("ekklesia_core_event"."stream" ~ '^[a-z][a-z0-9-]*:' and length("ekklesia_core_event"."stream") between 3 and 200),
	CONSTRAINT "ekklesia_core_event_type_check" CHECK ("ekklesia_core_event"."type" ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$' and length("ekklesia_core_event"."type") <= 128),
	CONSTRAINT "ekklesia_core_event_version_check" CHECK ("ekklesia_core_event"."version" between 1 and 1000),
	CONSTRAINT "ekklesia_core_event_payload_check" CHECK (jsonb_typeof("ekklesia_core_event"."payload") = 'object' and octet_length("ekklesia_core_event"."payload"::text) <= 1024)
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_event_consumer" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ekklesia_core_event_consumer_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"module_id" text NOT NULL,
	"subscription_id" text NOT NULL,
	"done_snapshot" "pg_snapshot",
	"target_snapshot" "pg_snapshot",
	"window_key" jsonb,
	"generation" bigint DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'reconciling' NOT NULL,
	"pause_reason" text,
	"state_since" timestamp with time zone DEFAULT now() NOT NULL,
	"reconcile_head" "pg_snapshot",
	"reconcile_attempts" integer DEFAULT 0 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_event_consumer_module_check" CHECK ("ekklesia_core_event_consumer"."module_id" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length("ekklesia_core_event_consumer"."module_id") <= 64),
	CONSTRAINT "ekklesia_core_event_consumer_subscription_check" CHECK ("ekklesia_core_event_consumer"."subscription_id" ~ '^[a-z][a-z0-9._-]*$' and length("ekklesia_core_event_consumer"."subscription_id") <= 128),
	CONSTRAINT "ekklesia_core_event_consumer_state_check" CHECK (("ekklesia_core_event_consumer"."state" in ('delivering', 'reconciling') and "ekklesia_core_event_consumer"."pause_reason" is null) or ("ekklesia_core_event_consumer"."state" = 'paused' and "ekklesia_core_event_consumer"."pause_reason" in ('failing', 'deferred-limit', 'operator'))),
	CONSTRAINT "ekklesia_core_event_consumer_counters_check" CHECK ("ekklesia_core_event_consumer"."generation" >= 0 and "ekklesia_core_event_consumer"."reconcile_attempts" >= 0 and "ekklesia_core_event_consumer"."consecutive_failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_event_deferred_stream" (
	"consumer_id" integer NOT NULL,
	"stream" text COLLATE "C" NOT NULL,
	"from_version" bigint NOT NULL,
	"through_version" bigint NOT NULL,
	"state" text NOT NULL,
	"state_since" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"first_failure_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error_code" text,
	CONSTRAINT "ekklesia_core_event_deferred_stream_pkey" PRIMARY KEY("consumer_id","stream"),
	CONSTRAINT "ekklesia_core_event_deferred_stream_versions_check" CHECK ("ekklesia_core_event_deferred_stream"."from_version" >= 1 and "ekklesia_core_event_deferred_stream"."from_version" <= "ekklesia_core_event_deferred_stream"."through_version"),
	CONSTRAINT "ekklesia_core_event_deferred_stream_state_check" CHECK ("ekklesia_core_event_deferred_stream"."state" in ('retrying', 'parked', 'reconciliation-required')),
	CONSTRAINT "ekklesia_core_event_deferred_stream_attempts_check" CHECK ("ekklesia_core_event_deferred_stream"."attempts" >= 0),
	CONSTRAINT "ekklesia_core_event_deferred_stream_error_check" CHECK ("ekklesia_core_event_deferred_stream"."last_error_code" is null or "ekklesia_core_event_deferred_stream"."last_error_code" ~ '^[a-z][a-z0-9-]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_event_delivery" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"latest_snapshot" "pg_snapshot",
	"restore_detected_at" timestamp with time zone,
	"rebaseline_count" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ekklesia_core_event_delivery_singleton_check" CHECK ("ekklesia_core_event_delivery"."id" = 'singleton'),
	CONSTRAINT "ekklesia_core_event_delivery_rebaseline_check" CHECK ("ekklesia_core_event_delivery"."rebaseline_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_event_stream" (
	"stream" text COLLATE "C" PRIMARY KEY NOT NULL,
	"last_version" bigint NOT NULL,
	CONSTRAINT "ekklesia_core_event_stream_last_version_check" CHECK ("ekklesia_core_event_stream"."last_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_deferred_stream" ADD CONSTRAINT "ekklesia_core_event_deferred_stream_consumer_fk" FOREIGN KEY ("consumer_id") REFERENCES "public"."ekklesia_core_event_consumer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_event_id_key" ON "ekklesia_core_event" USING btree ("id");--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_event_stream_version_key" ON "ekklesia_core_event" USING btree ("stream","stream_version");--> statement-breakpoint
CREATE INDEX "ekklesia_core_event_xid_idx" ON "ekklesia_core_event" USING btree ("xid");--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_event_consumer_subscription_key" ON "ekklesia_core_event_consumer" USING btree ("module_id","subscription_id");--> statement-breakpoint
-- ADR 0075 slice 2, as amended by ADR 0085 §2 and §3 (Stage 2 implementation plan, task 10). Below the
-- generated tables: the delivery row, the capture function, the refusals, their triggers, and the
-- recorded digests. Nothing here writes a consumer or a deferred stream: those change only through
-- the dispatcher's fenced Core functions (task 11).
--
-- The installation-wide delivery state's one row. `latest_snapshot` stays null until the dispatcher
-- records its first window, so restore check A cannot fire before then.
INSERT INTO "ekklesia_core_event_delivery" ("id") VALUES ('singleton');
--> statement-breakpoint
-- The only producer of events (ADR 0085 §2). It returns `trigger`, so PostgreSQL refuses a direct
-- call; it is `SECURITY DEFINER`, owned by the role that runs migrations, with a fixed search path,
-- and no role is granted `EXECUTE` on it: PostgreSQL does not check `EXECUTE` when a trigger fires.
-- It refuses to run anywhere but its own trigger on Core's Account table, as an AFTER row trigger, so
-- an owner who attaches it to another table makes that table's writes fail, not append.
--
-- The event's type and payload come from the row change, never from a caller, and are checked against
-- the version 1 schema of `@ekklesia/contracts` (`accountEventPayloadSchemas`): the Account's
-- identifier and, for `identity-changed`, which of its name, email, and verification changed, never the
-- values. An update that changes none of those, such as one touching only `updated_at`, appends nothing.
--
-- The stream head's upsert takes the head's row lock, held until this transaction ends, so a stream's
-- versions are gap-free and in commit order (ADR 0075 §3). Restore check A is embedded exactly as the
-- shared reader defines it (`RESTORE_CHECK_A_EXPRESSION`): a transaction visible in the dispatcher's
-- latest snapshot means a restore onto another cluster, and the append still succeeds and sets the
-- durable marker in the same transaction.
CREATE FUNCTION "ekklesia_core_event_capture_user"() RETURNS trigger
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
  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128
     OR account_id ~ '^[[:space:]]' OR account_id ~ '[[:space:]]$' THEN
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
-- `TRUNCATE` fires no row trigger, so it would change Accounts, or the log and its delivery state,
-- with no event (ADR 0085 §3). It is refused instead. PostgreSQL fires `BEFORE TRUNCATE` triggers on
-- every table a `TRUNCATE` reaches, through a list or `CASCADE` included.
CREATE FUNCTION "ekklesia_core_event_refuse_truncate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ekklesia event log: TRUNCATE of % is refused; remove rows one by one, through Core', TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
-- Changing an Account's identifier would end one Account and begin another with neither `deleted`
-- nor `created`, and identifiers are never reused (ADR 0075 §1, ADR 0085 §3). Any change of the value,
-- however it was made, is refused; an update leaving it unchanged proceeds.
CREATE FUNCTION "ekklesia_core_event_refuse_identifier_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'ekklesia event log: an Account''s identifier never changes';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_user_event_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_user" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_event_capture_user"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_user_refuse_identifier_change" BEFORE UPDATE ON "ekklesia_core_user" FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_event_refuse_identifier_change"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_user_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_user" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_event_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_event_stream_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event_stream" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_event_consumer_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event_consumer" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_event_deferred_stream_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event_deferred_stream" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_event_delivery_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event_delivery" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
-- Every event trigger fires in every session, including one that sets
-- `session_replication_role = replica` (ADR 0085 §2.6).
ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_event_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_refuse_identifier_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_event" ENABLE ALWAYS TRIGGER "ekklesia_core_event_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_stream" ENABLE ALWAYS TRIGGER "ekklesia_core_event_stream_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ENABLE ALWAYS TRIGGER "ekklesia_core_event_consumer_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_deferred_stream" ENABLE ALWAYS TRIGGER "ekklesia_core_event_deferred_stream_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_delivery" ENABLE ALWAYS TRIGGER "ekklesia_core_event_delivery_refuse_truncate";
--> statement-breakpoint
-- The event functions' digests, recorded as migrations 0011 and 0012 recorded the audit's (ADR 0080
-- §6, layer 2; ADR 0085 §2.6): the protection check compares each function with this release's
-- constant and with what was recorded here. The digest table refuses writes, so its refusal is lifted
-- for this one insert, inside this migration.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_event_capture_user()'), ('ekklesia_core_event_refuse_truncate()'), ('ekklesia_core_event_refuse_identifier_change()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
