-- ADR 0084 §5, P2 (issue #196): the security audit under the role split, in its strict form.
--
-- 1. The one append function becomes SECURITY DEFINER, owned by the role that runs migrations, with
--    a fixed search path. Appends keep running in the caller's transaction, so a service or capture
--    record still commits or rolls back with its change; what changes is whose privileges the insert
--    uses. The runtime role then needs no INSERT on the audit table (the privilege manifest removes
--    it), and restore check A sets the restore marker as the owner, so the runtime role needs no
--    UPDATE on that column either (the manifest narrows the sealer row's UPDATE to five columns).
--    The body is migration 0015's, unchanged.
-- 2. EXECUTE is revoked from PUBLIC on every function the audit's protection check covers, the
--    audit's and the event log's. With split roles, reconciliation grants the runtime role exactly
--    the manifest's; in single-role mode the one role owns them and needs no grant.
--
-- Not changed here (ADR 0084 P4): the runtime role still inserts links and moves the sealer's
-- progress, because the sealer still runs in the API process as that role.
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_append"(envelope jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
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
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_capture_user() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_refuse_truncate() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_refuse_identifier_change() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_acknowledge(integer,bigint,text,bigint,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_audit(jsonb,boolean,text,text,text,text,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_backoff(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_begin_reconciliation(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_begin_stream_reconciliation(integer,bigint,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_begin_window(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_checked_snapshot() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_claim(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_complete_window(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_convert(ekklesia_core_event_consumer,ekklesia_core_event_deferred_stream,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_defer(integer,bigint,text,bigint,text,timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_expect_next(ekklesia_core_event_consumer,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_expired(pg_snapshot) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_extend_deferral(integer,bigint,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_fail(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_fence(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_finish_reconciliation(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_finish_stream_reconciliation(integer,bigint,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_lock_consumer(integer,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_lock_consumer_unfenced(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_may_replay(ekklesia_core_event_consumer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_next(ekklesia_core_event_consumer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_operator_pause(integer,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_operator_reconcile(integer,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_operator_resume(integer,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_operator_retry(integer,text,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_operator_skip(integer,text,bigint,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_prune(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_rebaseline(text,jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_reconcile_failure(integer,bigint,text,timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_reconcile_fence(integer,bigint,integer,text,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_record_retention_snapshot() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_register_consumer(text,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_replay_acknowledge(integer,bigint,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_replay_failure(integer,bigint,text,bigint,text,timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_resume(integer,bigint,timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_stream_account(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_event_stream_reconcile_failure(integer,bigint,text,text,timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_refuse() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_guard_insert() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_attributed() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_described(text[],text,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_client_network(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_client_kind(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_session() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_account() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_user() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_verification() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_unattributed() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_fail(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_checkpointer_claim() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_record_checkpoint(bigint,bigint,bytea,timestamp with time zone,text,bytea) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_refuse_update() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) FROM PUBLIC;
--> statement-breakpoint
-- The append function's new digest (ADR 0080 §6, layer 2): the digest table refuses every write but
-- a migration's, which lifts its refusal for this statement only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_append(jsonb)'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_append(jsonb)');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
