CREATE TABLE "ekklesia_core_security_audit_checkpoint" (
	"number" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ekklesia_core_security_audit_checkpoint_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"seq" bigint NOT NULL,
	"link_hash" "bytea" NOT NULL,
	"at" timestamp (6) with time zone NOT NULL,
	"key_id" text,
	"signature" "bytea",
	"recorded_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_checkpoint_seq_check" CHECK ("ekklesia_core_security_audit_checkpoint"."seq" >= 1),
	CONSTRAINT "ekklesia_core_security_audit_checkpoint_hash_check" CHECK (octet_length("ekklesia_core_security_audit_checkpoint"."link_hash") = 32),
	CONSTRAINT "ekklesia_core_security_audit_checkpoint_signature_check" CHECK (("ekklesia_core_security_audit_checkpoint"."key_id" is null and "ekklesia_core_security_audit_checkpoint"."signature" is null) or ("ekklesia_core_security_audit_checkpoint"."key_id" ~ '^[0-9a-f]{64}$' and octet_length("ekklesia_core_security_audit_checkpoint"."signature") = 64))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit_checkpointer" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"generation" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_checkpointer_singleton_check" CHECK ("ekklesia_core_security_audit_checkpointer"."id" = 'singleton'),
	CONSTRAINT "ekklesia_core_security_audit_checkpointer_generation_check" CHECK ("ekklesia_core_security_audit_checkpointer"."generation" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_security_audit_checkpoint_seq_at_key" ON "ekklesia_core_security_audit_checkpoint" USING btree ("seq","at");--> statement-breakpoint
-- The audit worker's claim row (Stage 2 implementation plan, task 12). Its generation fences every
-- checkpoint the worker records.
INSERT INTO "ekklesia_core_security_audit_checkpointer" ("id", "generation") VALUES ('singleton', 0);
--> statement-breakpoint
-- One refusal per condition the checkpoint and re-baseline functions check. Messages name the
-- condition only, never a value.
CREATE FUNCTION "ekklesia_core_security_audit_fail"(code text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  CASE code
    WHEN 'E2C01' THEN RAISE EXCEPTION USING ERRCODE = 'E2C01', MESSAGE = 'ekklesia security audit: this session does not hold the audit worker''s claim';
    WHEN 'E2F01' THEN RAISE EXCEPTION USING ERRCODE = 'E2F01', MESSAGE = 'ekklesia security audit: this claim has been superseded';
    WHEN 'E2L01' THEN RAISE EXCEPTION USING ERRCODE = 'E2L01', MESSAGE = 'ekklesia security audit: the checkpoint does not name a sealed link';
    WHEN 'E2O01' THEN RAISE EXCEPTION USING ERRCODE = 'E2O01', MESSAGE = 'ekklesia security audit: the checkpoint is not after the last one';
    WHEN 'E2R01' THEN RAISE EXCEPTION USING ERRCODE = 'E2R01', MESSAGE = 'ekklesia security audit: no restore onto another cluster was detected';
    WHEN 'E2U01' THEN RAISE EXCEPTION USING ERRCODE = 'E2U01', MESSAGE = 'ekklesia security audit: committed records are still unsealed';
    WHEN 'E2S01' THEN RAISE EXCEPTION USING ERRCODE = 'E2S01', MESSAGE = 'ekklesia security audit: the sealer''s or the audit worker''s state is missing';
    ELSE RAISE EXCEPTION USING ERRCODE = 'E2V01', MESSAGE = 'ekklesia security audit: an argument is invalid';
  END CASE;
END;
$$;
--> statement-breakpoint
-- Takes the audit worker's claim: the session must hold its advisory lock (namespace 1500000013,
-- key 1), and the generation is incremented here because the runtime role cannot write it.
CREATE FUNCTION "ekklesia_core_security_audit_checkpointer_claim"() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  claimed bigint;
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
          AND classid = 1500000013::oid AND objid = 1::oid AND objsubid = 2) THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2C01');
  END IF;
  UPDATE "public"."ekklesia_core_security_audit_checkpointer" SET generation = generation + 1
   WHERE id = 'singleton' RETURNING generation INTO claimed;
  IF claimed IS NULL THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2S01');
  END IF;
  RETURN claimed;
END;
$$;
--> statement-breakpoint
-- Records one checkpoint (ADR 0080 §6), under the worker's current claim: the link must exist with
-- exactly that hash, and the checkpoint must come after the last one, by sequence number and by
-- time. It cannot check the signature (PostgreSQL holds no Ed25519); verification does, against keys
-- the database does not hold. It writes no audit record: the checkpoint row is the record, and a
-- record per checkpoint would itself be sealed, and so always leave new links to checkpoint.
CREATE FUNCTION "ekklesia_core_security_audit_record_checkpoint"(
  p_generation bigint, p_seq bigint, p_link_hash bytea, p_at timestamp with time zone,
  p_key_id text, p_signature bytea)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  state "public"."ekklesia_core_security_audit_checkpointer";
  last_seq bigint;
  last_at timestamp with time zone;
  stored bytea;
  recorded bigint;
BEGIN
  SELECT * INTO state FROM "public"."ekklesia_core_security_audit_checkpointer"
   WHERE id = 'singleton' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2S01');
  END IF;
  IF p_generation IS NULL OR state.generation <> p_generation THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2F01');
  END IF;
  IF p_seq IS NULL OR p_seq < 1 OR p_link_hash IS NULL OR octet_length(p_link_hash) <> 32
     OR p_at IS NULL OR p_at > clock_timestamp() + interval '10 minutes'
     OR NOT ((p_key_id IS NULL AND p_signature IS NULL)
             OR (p_key_id ~ '^[0-9a-f]{64}$' AND octet_length(p_signature) = 64)) THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2V01');
  END IF;
  SELECT l.link_hash INTO stored FROM "public"."ekklesia_core_security_audit_link" AS l
   WHERE l.seq = p_seq;
  IF NOT FOUND OR stored IS DISTINCT FROM p_link_hash THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2L01');
  END IF;
  SELECT c.seq, c.at INTO last_seq, last_at FROM "public"."ekklesia_core_security_audit_checkpoint" AS c
   ORDER BY c.number DESC LIMIT 1;
  IF FOUND AND (p_seq < last_seq OR p_at <= last_at) THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2O01');
  END IF;
  INSERT INTO "public"."ekklesia_core_security_audit_checkpoint"
    ("seq", "link_hash", "at", "key_id", "signature", "recorded_at")
  VALUES (p_seq, p_link_hash, p_at, p_key_id, p_signature, clock_timestamp())
  RETURNING "number" INTO recorded;
  RETURN recorded;
END;
$$;
--> statement-breakpoint
-- A record's only permitted change: the sealer's re-baseline after a restore onto another cluster
-- (ADR 0075 §3, ADR 0080 §6) rewrites the reader's transaction id of an **already sealed** record to
-- 2, PostgreSQL's frozen id, and nothing else. `xid` is not part of a record's hash
-- (`core/src/audit/canonical.ts`). Every other update is refused, as before.
CREATE FUNCTION "ekklesia_core_security_audit_refuse_update"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_setting('ekklesia.security_audit_rebaseline', true) = 'on'
     AND NEW."xid" = '2'::xid8
     AND (to_jsonb(NEW) - 'xid') = (to_jsonb(OLD) - 'xid')
     AND EXISTS (SELECT 1 FROM "public"."ekklesia_core_security_audit_link" AS l
                  WHERE l.record_id = OLD."id") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ekklesia security audit: % on % is refused', TG_OP, TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
-- The sealer's re-baseline after a restore onto another cluster (ADR 0080 §6, "re-baselined exactly
-- as in ADR 0075", after "one bounded sweep"). The sealer first seals every committed record that
-- has no link, by position, in this same REPEATABLE READ transaction; this function refuses unless
-- that left none, so every record visible in the new `done_snapshot` is already linked in it. Then
-- it rewrites every record's `xid` to 2, restarts the sealer's cursor at this transaction's
-- snapshot, clears the marker, and records `audit.restore.detected`. Records appended by
-- transactions still running keep their real ids and are sealed by the next window, exactly once.
CREATE FUNCTION "ekklesia_core_security_audit_rebaseline"(p_generation bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  sealer "public"."ekklesia_core_security_audit_sealer";
  current_snapshot pg_snapshot;
  detected boolean;
  rewritten bigint;
BEGIN
  SELECT * INTO sealer FROM "public"."ekklesia_core_security_audit_sealer"
   WHERE reader = 'sealer' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2S01');
  END IF;
  IF p_generation IS NULL OR sealer.generation <> p_generation THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2F01');
  END IF;
  SELECT s.snapshot,
         EXISTS (SELECT 1 FROM "public"."ekklesia_core_security_audit" AS a
                  WHERE a."xid" >= pg_snapshot_xmax(s.snapshot))
           OR coalesce(pg_snapshot_xmax(sealer.latest_snapshot) > pg_snapshot_xmax(s.snapshot), false)
    INTO current_snapshot, detected
    FROM (SELECT pg_current_snapshot() AS snapshot) AS s;
  IF NOT (detected OR sealer.restore_detected_at IS NOT NULL) THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2R01');
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_security_audit" AS a
              WHERE NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_security_audit_link" AS l
                                 WHERE l.record_id = a."id")) THEN
    PERFORM "public"."ekklesia_core_security_audit_fail"('E2U01');
  END IF;
  PERFORM set_config('ekklesia.security_audit_rebaseline', 'on', true);
  UPDATE "public"."ekklesia_core_security_audit" SET "xid" = '2'::xid8 WHERE "xid" <> '2'::xid8;
  GET DIAGNOSTICS rewritten = ROW_COUNT;
  PERFORM set_config('ekklesia.security_audit_rebaseline', 'off', true);
  UPDATE "public"."ekklesia_core_security_audit_sealer"
     SET done_snapshot = current_snapshot, target_snapshot = NULL, window_key = NULL,
         latest_snapshot = current_snapshot, restore_detected_at = NULL
   WHERE reader = 'sealer';
  PERFORM "public"."ekklesia_core_security_audit_append"(jsonb_build_object(
    'source', 'core', 'category', 'audit', 'action', 'audit.restore.detected', 'actionVersion', 1,
    'outcome', 'succeeded', 'actor', jsonb_build_object('kind', 'system'),
    'target', jsonb_build_object('kind', 'audit'), 'retentionClass', 'administrative',
    'metadata', jsonb_build_object('evidence', 'cluster', 'rebaselined', true,
                                   'recordsRewritten', rewritten)));
  RETURN rewritten;
END;
$$;
--> statement-breakpoint
-- #219: the append function's restore check A reads the sealer's row; a missing row now refuses the
-- append, instead of silently skipping the check. Otherwise unchanged from migration 0011.
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_append"(envelope jsonb) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  envelope_fields CONSTANT text[] := ARRAY[
    'source', 'moduleId', 'category', 'action', 'actionVersion', 'outcome', 'reasonCode', 'actor',
    'authority', 'actorSessionId', 'operatorLabel', 'target', 'subjectAccountId', 'permissionId',
    'scope', 'protectionLevel', 'metadata', 'correlationId', 'causedBy', 'clientNetwork',
    'clientKind', 'retentionClass', 'idempotencyKey'];
  text_fields CONSTANT text[] := ARRAY[
    'source', 'moduleId', 'category', 'action', 'outcome', 'reasonCode', 'authority',
    'actorSessionId', 'subjectAccountId', 'permissionId', 'scope', 'protectionLevel',
    'correlationId', 'causedBy', 'clientNetwork', 'clientKind', 'retentionClass', 'idempotencyKey'];
  field text;
  entry jsonb;
  actor jsonb;
  target jsonb;
  operator_value jsonb;
  metadata jsonb;
  latest_snapshot pg_snapshot;
  appended uuid;
BEGIN
  IF envelope IS NULL OR jsonb_typeof(envelope) <> 'object' THEN
    RAISE EXCEPTION 'ekklesia security audit: a record must be a JSON object';
  END IF;
  FOR field, entry IN SELECT e.key, e.value FROM jsonb_each(envelope) AS e LOOP
    IF NOT field = ANY (envelope_fields) THEN
      RAISE EXCEPTION 'ekklesia security audit: a record carries a field outside the envelope';
    END IF;
    IF field = ANY (text_fields) AND jsonb_typeof(entry) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'ekklesia security audit: an envelope field has the wrong type';
    END IF;
  END LOOP;
  IF jsonb_typeof(envelope -> 'actionVersion') IS DISTINCT FROM 'number'
     OR (envelope ->> 'actionVersion')::numeric <> trunc((envelope ->> 'actionVersion')::numeric) THEN
    RAISE EXCEPTION 'ekklesia security audit: actionVersion must be an integer';
  END IF;

  actor := envelope -> 'actor';
  IF jsonb_typeof(actor) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(actor) AS k WHERE k NOT IN ('kind', 'id'))
     OR jsonb_typeof(actor -> 'kind') IS DISTINCT FROM 'string'
     OR coalesce(jsonb_typeof(actor -> 'id'), 'null') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'ekklesia security audit: actor must be {kind, id}';
  END IF;
  target := envelope -> 'target';
  IF target IS NOT NULL AND jsonb_typeof(target) <> 'null' AND (
       jsonb_typeof(target) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(target) AS k WHERE k NOT IN ('kind', 'id'))
       OR jsonb_typeof(target -> 'kind') IS DISTINCT FROM 'string'
       OR coalesce(jsonb_typeof(target -> 'id'), 'null') NOT IN ('string', 'null')) THEN
    RAISE EXCEPTION 'ekklesia security audit: target must be {kind, id}';
  END IF;
  IF jsonb_typeof(target) = 'null' THEN
    target := NULL;
  END IF;
  operator_value := envelope -> 'operatorLabel';
  IF operator_value IS NOT NULL AND jsonb_typeof(operator_value) <> 'null' AND (
       jsonb_typeof(operator_value) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(operator_value) AS k WHERE k NOT IN ('label', 'systemUser'))
       OR coalesce(jsonb_typeof(operator_value -> 'label'), 'null') NOT IN ('string', 'null')
       OR coalesce(jsonb_typeof(operator_value -> 'systemUser'), 'null') NOT IN ('string', 'null')) THEN
    RAISE EXCEPTION 'ekklesia security audit: operatorLabel must be {label, systemUser}';
  END IF;
  IF jsonb_typeof(operator_value) = 'null' THEN
    operator_value := NULL;
  END IF;

  -- Metadata holds identifiers, enumerations, counts, and booleans only (ADR 0080 §2 and §11):
  -- at most 16 keys, scalar values, strings of up to 200 characters, integral numbers.
  metadata := coalesce(envelope -> 'metadata', '{}'::jsonb);
  IF jsonb_typeof(metadata) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(metadata)) > 16 THEN
    RAISE EXCEPTION 'ekklesia security audit: metadata must be an object of at most 16 keys';
  END IF;
  FOR field, entry IN SELECT e.key, e.value FROM jsonb_each(metadata) AS e LOOP
    IF field !~ '^[a-z][A-Za-z0-9]{0,63}$'
       OR jsonb_typeof(entry) NOT IN ('string', 'number', 'boolean')
       OR (jsonb_typeof(entry) = 'string' AND length(entry #>> '{}') > 200)
       OR (jsonb_typeof(entry) = 'number' AND ((entry #>> '{}')::numeric <> trunc((entry #>> '{}')::numeric)
           OR abs((entry #>> '{}')::numeric) > 9007199254740991)) THEN
      RAISE EXCEPTION 'ekklesia security audit: metadata may hold only short scalar values';
    END IF;
  END LOOP;

  -- Restore check A (ADR 0075 §3; core/src/events/restore.ts, RESTORE_CHECK_A_EXPRESSION). Without
  -- the sealer's row the check cannot run, so the append is refused (#219), never let through.
  SELECT s.latest_snapshot INTO latest_snapshot
    FROM "ekklesia_core_security_audit_sealer" AS s WHERE s.reader = 'sealer';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ekklesia security audit: the sealer''s state is missing, so restore detection cannot run';
  END IF;
  IF latest_snapshot IS NOT NULL AND pg_visible_in_snapshot(pg_current_xact_id(), latest_snapshot) THEN
    UPDATE "ekklesia_core_security_audit_sealer"
       SET restore_detected_at = clock_timestamp()
     WHERE reader = 'sealer' AND restore_detected_at IS NULL;
  END IF;

  PERFORM set_config('ekklesia.security_audit_append', 'on', true);
  INSERT INTO "ekklesia_core_security_audit" (
    "id", "xid", "envelope_version", "imported", "source", "module_id", "category", "action",
    "action_version", "outcome", "reason_code", "actor_kind", "actor_id", "authority",
    "actor_session_id", "operator_label", "operator_system_user", "target_kind", "target_id",
    "subject_account_id", "permission_id", "scope", "protection_level", "metadata",
    "correlation_id", "caused_by", "client_network", "client_kind", "retention_class",
    "idempotency_key", "occurred_at")
  VALUES (
    gen_random_uuid(), pg_current_xact_id(), 1, false, envelope ->> 'source', envelope ->> 'moduleId',
    envelope ->> 'category', envelope ->> 'action', (envelope ->> 'actionVersion')::integer,
    envelope ->> 'outcome', envelope ->> 'reasonCode', actor ->> 'kind', actor ->> 'id',
    envelope ->> 'authority', envelope ->> 'actorSessionId', operator_value ->> 'label',
    operator_value ->> 'systemUser', target ->> 'kind', target ->> 'id', envelope ->> 'subjectAccountId',
    envelope ->> 'permissionId', envelope ->> 'scope', envelope ->> 'protectionLevel', metadata,
    envelope ->> 'correlationId', (envelope ->> 'causedBy')::uuid, (envelope ->> 'clientNetwork')::cidr,
    envelope ->> 'clientKind', envelope ->> 'retentionClass', envelope ->> 'idempotencyKey',
    clock_timestamp())
  ON CONFLICT ("source", (coalesce("module_id", '')), "idempotency_key")
    WHERE "idempotency_key" IS NOT NULL DO NOTHING
  RETURNING "id" INTO appended;
  PERFORM set_config('ekklesia.security_audit_append', 'off', true);

  IF appended IS NULL THEN
    -- The same producer step, repeated after a crash: its first record stands (ADR 0080 §5).
    SELECT a."id" INTO appended FROM "ekklesia_core_security_audit" AS a
     WHERE a."source" = envelope ->> 'source'
       AND coalesce(a."module_id", '') = coalesce(envelope ->> 'moduleId', '')
       AND a."idempotency_key" = envelope ->> 'idempotencyKey';
  END IF;
  RETURN appended;
END;
$$;
--> statement-breakpoint
-- Records: deletes are refused as before; updates go through the narrow re-baseline rule above.
DROP TRIGGER "ekklesia_core_security_audit_refuse_change" ON "ekklesia_core_security_audit";
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_refuse_delete" BEFORE DELETE ON "ekklesia_core_security_audit"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_refuse_update" BEFORE UPDATE ON "ekklesia_core_security_audit"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse_update"();
--> statement-breakpoint
-- Checkpoints are never changed or removed (ADR 0080 §6, layer 2).
CREATE TRIGGER "ekklesia_core_security_audit_checkpoint_refuse_change" BEFORE UPDATE OR DELETE ON "ekklesia_core_security_audit_checkpoint"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_checkpoint_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_checkpoint"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
-- The sealer's and the worker's single rows cannot be removed (#219): without the sealer's row,
-- restore detection would be off.
CREATE TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete" BEFORE DELETE ON "ekklesia_core_security_audit_sealer"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_sealer_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_sealer"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_checkpointer_refuse_delete" BEFORE DELETE ON "ekklesia_core_security_audit_checkpointer"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_checkpointer_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_checkpointer"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_refuse_delete";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_refuse_update";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_checkpoint" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_checkpoint_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_checkpoint" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_checkpoint_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_sealer" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_sealer" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_sealer_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_checkpointer" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_checkpointer_refuse_delete";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_checkpointer" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_checkpointer_refuse_truncate";
--> statement-breakpoint
-- The digests (ADR 0080 §6, layer 2): the replaced append function's new one, and the new
-- functions'. The digest table refuses every write but a migration's, which lifts its refusal for
-- these statements only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_append(jsonb)'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_append(jsonb)');
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_security_audit_fail(text)'), ('ekklesia_core_security_audit_checkpointer_claim()'), ('ekklesia_core_security_audit_record_checkpoint(bigint,bigint,bytea,timestamp with time zone,text,bytea)'), ('ekklesia_core_security_audit_refuse_update()'), ('ekklesia_core_security_audit_rebaseline(bigint)')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
