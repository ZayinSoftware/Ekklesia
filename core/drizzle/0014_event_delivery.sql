CREATE TABLE "ekklesia_core_event_retention_snapshot" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ekklesia_core_event_retention_snapshot_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"snapshot" "pg_snapshot" NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ADD COLUMN "paused_state" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ADD COLUMN "reconcile_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ADD COLUMN "last_error_code" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_deferred_stream" ADD COLUMN "reconcile_through_version" bigint;--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_delivery" ADD COLUMN "pruned_through" "pg_snapshot";--> statement-breakpoint
CREATE INDEX "ekklesia_core_event_retention_snapshot_recorded_idx" ON "ekklesia_core_event_retention_snapshot" USING btree ("recorded_at");--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ADD CONSTRAINT "ekklesia_core_event_consumer_paused_state_check" CHECK (("ekklesia_core_event_consumer"."state" = 'paused') = ("ekklesia_core_event_consumer"."paused_state" is not null) and ("ekklesia_core_event_consumer"."paused_state" is null or "ekklesia_core_event_consumer"."paused_state" in ('delivering', 'reconciling')));--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_consumer" ADD CONSTRAINT "ekklesia_core_event_consumer_error_check" CHECK ("ekklesia_core_event_consumer"."last_error_code" is null or "ekklesia_core_event_consumer"."last_error_code" ~ '^[a-z][a-z0-9-]{0,63}$');--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_deferred_stream" ADD CONSTRAINT "ekklesia_core_event_deferred_stream_reconcile_check" CHECK ("ekklesia_core_event_deferred_stream"."reconcile_through_version" is null or ("ekklesia_core_event_deferred_stream"."state" = 'reconciliation-required' and "ekklesia_core_event_deferred_stream"."reconcile_through_version" >= 0));--> statement-breakpoint
-- ADR 0075 slice 3, as amended by ADR 0085 §4–§6 (Stage 2 implementation plan, task 11). Below the
-- generated changes: the event dispatcher's delivery-state transitions. The runtime role holds SELECT
-- only on every event table (ADR 0085 §4.1), so every change of a consumer, a deferred stream, the
-- delivery row, or a retention snapshot goes through one of these functions (§4.2). Each is
-- `SECURITY DEFINER`, owned by the role that runs migrations, with a fixed search path; `EXECUTE` is
-- granted to the runtime role by the privilege manifest, never to `PUBLIC`.
--
-- What they enforce, and what they do not (ADR 0085 §4.4): valid steps of ADR 0075's state machine,
-- fenced by the claimer's generation; one event per acknowledgement, always the next event of the
-- window, recomputed here with the snapshot reader's own predicate; snapshots taken here, never
-- accepted; deferred-state bounds (§5) under the consumer's row lock, so concurrent callers cannot
-- exceed them; errors as codes from a fixed set; and an audit record, in the same transaction, for
-- every skip, conversion, re-baseline, and operator action. They do **not** check who the caller is:
-- any SQL running as the runtime role can call them and name any consumer. That is ADR 0085's stated
-- shared-role limit, tracked by #206 until track M1.
--
-- Time. A caller may pass the dispatcher's clock (`p_now`) to the retry-scheduling transitions only:
-- it sets when a retry is next due, a deferred stream's first failure, and so, with the attempt count,
-- when a stream parks. Retention snapshots, pruning, and every recorded state time use the database's
-- own clock, and the time ceiling compares the database's clock with the first failure. A caller that
-- lies about the time can therefore only schedule retries, park a stream (12 attempts park it
-- whatever the clock says), or bring forward or delay a ceiling conversion, which is itself an
-- audited reconciliation: it cannot make pruning delete an event a deferred stream still owes.
--
-- Errors carry fixed messages and these SQLSTATEs, which Core maps to sanitized codes:
--   E1F01 fenced (no consumer with that generation)  E1W01 not the next event, or window state
--   E1S01 the consumer's state does not allow it      E1X01 the consumer is expired
--   E1R01 restore detected: delivery fails closed     E1D01 the delivery row is missing
--   E1C01 the claim's lock is not held                 E1A01 the audit record is missing or invalid
--   E1V01 an argument is invalid                       E1N01 no such consumer or deferred stream

-- Internal helpers: no role but the owner may execute them; the transitions call them as the owner.

-- ADR 0085 §5's backoff: 30 s, doubling, at most 1 h, ±20 % jitter (capped at 1 h).
CREATE FUNCTION "ekklesia_core_event_backoff"(attempt integer) RETURNS interval
LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT least(
    interval '30 seconds' * power(2, least(greatest(attempt, 1) - 1, 16)) * (0.8 + random() * 0.4),
    interval '1 hour')
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_event_fail"(code text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  CASE code
    WHEN 'E1F01' THEN RAISE EXCEPTION USING ERRCODE = 'E1F01', MESSAGE = 'ekklesia event delivery: this claim has been superseded';
    WHEN 'E1W01' THEN RAISE EXCEPTION USING ERRCODE = 'E1W01', MESSAGE = 'ekklesia event delivery: not the next event of the window, or the window is not in the required state';
    WHEN 'E1S01' THEN RAISE EXCEPTION USING ERRCODE = 'E1S01', MESSAGE = 'ekklesia event delivery: the consumer is not in a state that allows this';
    WHEN 'E1X01' THEN RAISE EXCEPTION USING ERRCODE = 'E1X01', MESSAGE = 'ekklesia event delivery: the consumer is expired and must reconcile first';
    WHEN 'E1R01' THEN RAISE EXCEPTION USING ERRCODE = 'E1R01', MESSAGE = 'ekklesia event delivery: a restore onto another cluster was detected; delivery and pruning are stopped until the log is re-baselined';
    WHEN 'E1D01' THEN RAISE EXCEPTION USING ERRCODE = 'E1D01', MESSAGE = 'ekklesia event delivery: the delivery state is missing';
    WHEN 'E1C01' THEN RAISE EXCEPTION USING ERRCODE = 'E1C01', MESSAGE = 'ekklesia event delivery: this session does not hold the consumer''s claim';
    WHEN 'E1A01' THEN RAISE EXCEPTION USING ERRCODE = 'E1A01', MESSAGE = 'ekklesia event delivery: this change needs its audit record';
    WHEN 'E1N01' THEN RAISE EXCEPTION USING ERRCODE = 'E1N01', MESSAGE = 'ekklesia event delivery: no such consumer or deferred stream';
    ELSE RAISE EXCEPTION USING ERRCODE = 'E1V01', MESSAGE = 'ekklesia event delivery: an argument is invalid';
  END CASE;
END;
$$;
--> statement-breakpoint
-- Fences: locks the consumer's row for the rest of the transaction, only while its generation is the
-- caller's. Every claimer transition begins here, so all of one consumer's transitions serialize on
-- this lock, which is what makes the deferred-state bounds hold under concurrent callers.
CREATE FUNCTION "ekklesia_core_event_lock_consumer"(p_consumer integer, p_generation bigint)
RETURNS "ekklesia_core_event_consumer"
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  SELECT * INTO c FROM "public"."ekklesia_core_event_consumer"
   WHERE id = p_consumer AND generation = p_generation FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1F01');
  END IF;
  RETURN c;
END;
$$;
--> statement-breakpoint
-- Whether a consumer's `done` no longer covers what pruning deleted (ADR 0075 §3: current only if
-- xmax(prunedThrough) <= xmin(done)). Conservative near the boundary, never missing a needed one.
CREATE FUNCTION "ekklesia_core_event_expired"(done pg_snapshot) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce((
    SELECT d.pruned_through IS NOT NULL
           AND (done IS NULL OR pg_snapshot_xmax(d.pruned_through) > pg_snapshot_xmin(done))
      FROM "public"."ekklesia_core_event_delivery" AS d WHERE d.id = 'singleton'), false)
$$;
--> statement-breakpoint
-- The next event of the consumer's window after its `window_key`: the snapshot reader's own window
-- predicate and key order (core/src/events/window.ts), evaluated here so no caller positions it.
CREATE FUNCTION "ekklesia_core_event_next"(c "ekklesia_core_event_consumer")
RETURNS TABLE (stream text, stream_version bigint)
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT e."stream"::text, e."stream_version"
    FROM "public"."ekklesia_core_event" AS e
   WHERE e."xid" >= pg_snapshot_xmin(c.done_snapshot)
     AND e."xid" < pg_snapshot_xmax(c.target_snapshot)
     AND pg_visible_in_snapshot(e."xid", c.target_snapshot)
     AND NOT pg_visible_in_snapshot(e."xid", c.done_snapshot)
     AND (c.window_key IS NULL
          OR (e."stream", e."stream_version") > ((c.window_key ->> 0) COLLATE "C", (c.window_key ->> 1)::bigint))
   ORDER BY e."stream", e."stream_version"
   LIMIT 1
$$;
--> statement-breakpoint
-- Checks that the caller's (stream, version) is exactly the window's next event, for a consumer in
-- the main pass, and that the consumer has not expired.
CREATE FUNCTION "ekklesia_core_event_expect_next"(
  c "ekklesia_core_event_consumer", p_stream text, p_version bigint)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  next_stream text;
  next_version bigint;
BEGIN
  IF c.state <> 'delivering' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  IF "public"."ekklesia_core_event_expired"(c.done_snapshot) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1X01');
  END IF;
  IF c.target_snapshot IS NULL OR c.done_snapshot IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  SELECT n.stream, n.stream_version INTO next_stream, next_version
    FROM "public"."ekklesia_core_event_next"(c) AS n;
  IF NOT FOUND OR next_stream IS DISTINCT FROM p_stream OR next_version IS DISTINCT FROM p_version THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
END;
$$;
--> statement-breakpoint
-- A snapshot taken with restore check B in the same statement (core/src/events/restore.ts,
-- takeCheckedSnapshot), recorded as the installation's `latest_snapshot`. Fails closed while the
-- restore marker is set or check B fails. The delivery row is locked for the rest of the transaction.
CREATE FUNCTION "ekklesia_core_event_checked_snapshot"() RETURNS pg_snapshot
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  delivery "public"."ekklesia_core_event_delivery";
  current_snapshot pg_snapshot;
  ahead boolean;
BEGIN
  SELECT * INTO delivery FROM "public"."ekklesia_core_event_delivery" WHERE id = 'singleton' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1D01');
  END IF;
  IF delivery.restore_detected_at IS NOT NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1R01');
  END IF;
  SELECT s.snapshot,
         EXISTS (SELECT 1 FROM "public"."ekklesia_core_event" AS e WHERE e."xid" >= pg_snapshot_xmax(s.snapshot))
    INTO current_snapshot, ahead
    FROM (SELECT pg_current_snapshot() AS snapshot) AS s;
  IF ahead OR coalesce(pg_snapshot_xmax(delivery.latest_snapshot) > pg_snapshot_xmax(current_snapshot), false) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1R01');
  END IF;
  UPDATE "public"."ekklesia_core_event_delivery" SET latest_snapshot = current_snapshot WHERE id = 'singleton';
  RETURN current_snapshot;
END;
$$;
--> statement-breakpoint
-- The account in a stream's name, for an audit record's subject, or null for any other stream.
CREATE FUNCTION "ekklesia_core_event_stream_account"(p_stream text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN starts_with(p_stream, 'account:') THEN substr(p_stream, 9) END
$$;
--> statement-breakpoint
-- Writes one `platform` audit record through the audit's one append function (ADR 0080), in the
-- calling transaction. The caller's envelope supplies who acted (actor, authority, operator label,
-- correlation) and nothing else: the action, target, subject, and metadata are set here from what
-- the transition actually did. In particular no idempotency key is taken from the caller: the append
-- function answers a repeated key with the earlier record and writes nothing, which would let a
-- transition commit without a record of its own. A missing or wrong envelope fails the transition (E1A01), so the
-- change cannot commit without its record. With no envelope and `p_system`, Core records itself as
-- the actor: the dispatcher's own conversions and an automatic re-baseline.
CREATE FUNCTION "ekklesia_core_event_audit"(
  p_envelope jsonb, p_system boolean, p_action text, p_target_kind text, p_target_id text,
  p_subject text, p_metadata jsonb)
RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  supplied jsonb;
  envelope jsonb;
BEGIN
  IF p_envelope IS NULL THEN
    IF NOT p_system THEN
      PERFORM "public"."ekklesia_core_event_fail"('E1A01');
    END IF;
    supplied := jsonb_build_object('actor', jsonb_build_object('kind', 'system'));
  ELSE
    IF jsonb_typeof(p_envelope) IS DISTINCT FROM 'object'
       OR p_envelope ->> 'source' IS DISTINCT FROM 'core'
       OR p_envelope ->> 'action' IS DISTINCT FROM p_action
       OR jsonb_typeof(p_envelope -> 'actor') IS DISTINCT FROM 'object'
       OR p_envelope -> 'actor' ->> 'kind' NOT IN ('operator', 'system') THEN
      PERFORM "public"."ekklesia_core_event_fail"('E1A01');
    END IF;
    SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO supplied
      FROM jsonb_each(p_envelope) AS e
     WHERE e.key IN ('actor', 'authority', 'operatorLabel', 'correlationId');
  END IF;
  envelope := supplied || jsonb_strip_nulls(jsonb_build_object(
    'source', 'core', 'category', 'platform', 'action', p_action, 'actionVersion', 1,
    'outcome', 'succeeded', 'retentionClass', 'administrative',
    'target', jsonb_strip_nulls(jsonb_build_object('kind', p_target_kind, 'id', p_target_id)),
    'subjectAccountId', p_subject, 'metadata', p_metadata));
  RETURN "public"."ekklesia_core_security_audit_append"(envelope);
EXCEPTION
  WHEN SQLSTATE 'E1A01' THEN RAISE;
  WHEN OTHERS THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1A01');
    RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Converts a deferred stream to `reconciliation-required` (ADR 0075 §3's ceiling, ADR 0085 §5's
-- version bound), with its audit record, before any of its events is released to pruning.
CREATE FUNCTION "ekklesia_core_event_convert"(
  c "ekklesia_core_event_consumer", d "ekklesia_core_event_deferred_stream", p_reason text,
  p_through bigint)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE "public"."ekklesia_core_event_deferred_stream"
     SET state = 'reconciliation-required', through_version = p_through, state_since = now(),
         attempts = 0, next_attempt_at = now(), reconcile_through_version = NULL
   WHERE consumer_id = c.id AND stream = d.stream;
  PERFORM "public"."ekklesia_core_event_audit"(
    NULL, true, 'events.consumer.convert', 'module', c.module_id,
    "public"."ekklesia_core_event_stream_account"(d.stream),
    jsonb_build_object('subscription', c.subscription_id, 'reason', p_reason,
                       'fromVersion', d.from_version, 'throughVersion', p_through));
END;
$$;
--> statement-breakpoint
-- The transitions the runtime role may call (ADR 0085 §4.2).

-- Creates a module subscription's consumer if it does not exist, and returns its id. A new consumer
-- starts `reconciling`, with no starting point, so it reconciles before its first event (ADR 0075
-- §3). ADR 0085 §4.2's list does not name this step: it creates the row every other one changes.
CREATE FUNCTION "ekklesia_core_event_register_consumer"(p_module text, p_subscription text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  consumer_id integer;
BEGIN
  IF p_module IS NULL OR p_subscription IS NULL
     OR p_module !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' OR length(p_module) > 64
     OR p_subscription !~ '^[a-z][a-z0-9._-]*$' OR length(p_subscription) > 128 THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  INSERT INTO "public"."ekklesia_core_event_consumer" (module_id, subscription_id)
  VALUES (p_module, p_subscription)
  ON CONFLICT (module_id, subscription_id) DO NOTHING;
  SELECT id INTO consumer_id FROM "public"."ekklesia_core_event_consumer"
   WHERE module_id = p_module AND subscription_id = p_subscription;
  RETURN consumer_id;
END;
$$;
--> statement-breakpoint
-- Claim (ADR 0075 §3): the caller's session must already hold the consumer's advisory lock (task 7's
-- claim takes it); the generation, the fencing token, is incremented and returned.
CREATE FUNCTION "ekklesia_core_event_claim"(p_consumer integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  claimed bigint;
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
          AND classid = 1500000011::oid AND objid = p_consumer::oid AND objsubid = 2) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1C01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer" SET generation = generation + 1
   WHERE id = p_consumer RETURNING generation INTO claimed;
  IF claimed IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1N01');
  END IF;
  RETURN claimed;
END;
$$;
--> statement-breakpoint
-- Fence (task 7's `fence`): locks the row under the caller's generation and returns its cursor.
CREATE FUNCTION "ekklesia_core_event_fence"(p_consumer integer, p_generation bigint)
RETURNS TABLE (done text, target text, window_key jsonb, generation text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  RETURN QUERY SELECT c.done_snapshot::text, c.target_snapshot::text, c.window_key, c.generation::text;
END;
$$;
--> statement-breakpoint
-- Begins a window: `target := pg_current_snapshot()`, taken here with check B, never accepted.
CREATE FUNCTION "ekklesia_core_event_begin_window"(p_consumer integer, p_generation bigint)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  target pg_snapshot;
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state <> 'delivering' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  IF "public"."ekklesia_core_event_expired"(c.done_snapshot) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1X01');
  END IF;
  IF c.target_snapshot IS NOT NULL OR c.done_snapshot IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  target := "public"."ekklesia_core_event_checked_snapshot"();
  UPDATE "public"."ekklesia_core_event_consumer"
     SET target_snapshot = target, window_key = NULL WHERE id = c.id;
  RETURN target::text;
END;
$$;
--> statement-breakpoint
-- Acknowledges exactly one event: the window's next, for a stream not deferred for this consumer.
-- Commit it in the handler's transaction, so the handler's effects and the acknowledgement commit
-- together (ADR 0075 §3). `p_handled` says whether a handler ran, for the consecutive-failure count.
CREATE FUNCTION "ekklesia_core_event_acknowledge"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint,
  p_handled boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  PERFORM "public"."ekklesia_core_event_expect_next"(c, p_stream, p_version);
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_deferred_stream"
              WHERE consumer_id = c.id AND stream = p_stream) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET window_key = jsonb_build_array(p_stream, p_version::text),
         consecutive_failures = CASE WHEN coalesce(p_handled, false) THEN 0 ELSE consecutive_failures END
   WHERE id = c.id;
END;
$$;
--> statement-breakpoint
-- The handler failed on the window's next event, in a stream not yet deferred (ADR 0075 §3; ADR 0085
-- §5). Unless a bound is reached, the stream is deferred and the window moves past the event. At 100
-- deferred streams the consumer pauses (`deferred-limit`); at the fifth consecutive failure it pauses
-- (`failing`, with backoff). A pause neither defers nor acknowledges the event: `window_key` stays.
CREATE FUNCTION "ekklesia_core_event_defer"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint, p_error text,
  p_now timestamptz)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  failures integer;
  deferred_count bigint;
BEGIN
  IF p_error IS NULL OR p_error NOT IN ('handler-failed', 'handler-deadline', 'transaction-failed', 'payload-invalid')
     OR p_now IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  PERFORM "public"."ekklesia_core_event_expect_next"(c, p_stream, p_version);
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_deferred_stream"
              WHERE consumer_id = c.id AND stream = p_stream) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  failures := c.consecutive_failures + 1;
  SELECT count(*) INTO deferred_count FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id;
  IF deferred_count >= 100 THEN
    UPDATE "public"."ekklesia_core_event_consumer"
       SET state = 'paused', pause_reason = 'deferred-limit', paused_state = 'delivering',
           state_since = now(), consecutive_failures = failures, last_error_code = p_error,
           next_attempt_at = NULL
     WHERE id = c.id;
    RETURN 'paused-deferred-limit';
  END IF;
  IF failures >= 5 THEN
    UPDATE "public"."ekklesia_core_event_consumer"
       SET state = 'paused', pause_reason = 'failing', paused_state = 'delivering',
           state_since = now(), consecutive_failures = failures, last_error_code = p_error,
           next_attempt_at = p_now + "public"."ekklesia_core_event_backoff"(failures - 4)
     WHERE id = c.id;
    RETURN 'paused-failing';
  END IF;
  INSERT INTO "public"."ekklesia_core_event_deferred_stream" (
    consumer_id, stream, from_version, through_version, state, state_since, attempts,
    first_failure_at, next_attempt_at, last_error_code)
  VALUES (c.id, p_stream, p_version, p_version, 'retrying', now(), 1, p_now,
          p_now + "public"."ekklesia_core_event_backoff"(1), p_error);
  UPDATE "public"."ekklesia_core_event_consumer"
     SET window_key = jsonb_build_array(p_stream, p_version::text), consecutive_failures = failures,
         last_error_code = p_error
   WHERE id = c.id;
  RETURN 'deferred';
END;
$$;
--> statement-breakpoint
-- The window's next event is in a stream already deferred for this consumer: no handler runs, the
-- deferred range grows to it, and the window moves past it (ADR 0075 §3). Past 100 owed versions the
-- stream becomes `reconciliation-required`, audited, before any of its events is released (ADR 0085
-- §5). A stream already awaiting reconciliation keeps growing; its reconciliation covers it.
CREATE FUNCTION "ekklesia_core_event_extend_deferral"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
  outcome text := 'extended';
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  PERFORM "public"."ekklesia_core_event_expect_next"(c, p_stream, p_version);
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND OR d.through_version + 1 <> p_version THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  IF d.state <> 'reconciliation-required' AND p_version - d.from_version + 1 > 100 THEN
    PERFORM "public"."ekklesia_core_event_convert"(c, d, 'version-bound', p_version);
    outcome := 'converted';
  ELSE
    UPDATE "public"."ekklesia_core_event_deferred_stream" SET through_version = p_version
     WHERE consumer_id = c.id AND stream = p_stream;
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET window_key = jsonb_build_array(p_stream, p_version::text) WHERE id = c.id;
  RETURN outcome;
END;
$$;
--> statement-breakpoint
-- Completes the window only when nothing is left in it (task 7's `completeWindow`): `done := target`.
CREATE FUNCTION "ekklesia_core_event_complete_window"(p_consumer integer, p_generation bigint)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state <> 'delivering' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  IF "public"."ekklesia_core_event_expired"(c.done_snapshot) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1X01');
  END IF;
  IF c.target_snapshot IS NULL OR c.done_snapshot IS NULL
     OR EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_next"(c)) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET done_snapshot = target_snapshot, target_snapshot = NULL, window_key = NULL
   WHERE id = c.id;
  RETURN c.target_snapshot::text;
END;
$$;
--> statement-breakpoint
-- Whether a consumer may replay its deferred streams: delivering, or paused by a bound (ADR 0085 §5:
-- replay passes continue while paused), never reconciling or paused by an operator.
CREATE FUNCTION "ekklesia_core_event_may_replay"(c "ekklesia_core_event_consumer") RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT c.state = 'delivering' OR (c.state = 'paused' AND c.pause_reason IN ('failing', 'deferred-limit'))
$$;
--> statement-breakpoint
-- A replayed event was handled: the deferred stream's head moves to the next version, or the row is
-- deleted after its last one (ADR 0075 §3, *The replay pass*). Commit it in the handler's transaction.
CREATE FUNCTION "ekklesia_core_event_replay_acknowledge"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF NOT "public"."ekklesia_core_event_may_replay"(c) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND OR d.state <> 'retrying' OR d.from_version <> p_version
     OR NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_event"
                     WHERE "stream" = p_stream AND "stream_version" = p_version) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  IF p_version >= d.through_version THEN
    DELETE FROM "public"."ekklesia_core_event_deferred_stream" WHERE consumer_id = c.id AND stream = p_stream;
  ELSE
    UPDATE "public"."ekklesia_core_event_deferred_stream" SET from_version = p_version + 1
     WHERE consumer_id = c.id AND stream = p_stream;
  END IF;
END;
$$;
--> statement-breakpoint
-- A replay failed: one more attempt, with backoff, until the budget (12 attempts or 24 hours since
-- the first failure, whichever comes first) parks the stream for an operator (ADR 0085 §5).
CREATE FUNCTION "ekklesia_core_event_replay_failure"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint, p_error text,
  p_now timestamptz)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
  attempt integer;
BEGIN
  IF p_error IS NULL OR p_error NOT IN ('handler-failed', 'handler-deadline', 'transaction-failed', 'payload-invalid', 'event-missing')
     OR p_now IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF NOT "public"."ekklesia_core_event_may_replay"(c) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND OR d.state <> 'retrying' OR d.from_version <> p_version THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  attempt := d.attempts + 1;
  IF attempt >= 12 OR p_now - d.first_failure_at >= interval '24 hours' THEN
    UPDATE "public"."ekklesia_core_event_deferred_stream"
       SET state = 'parked', attempts = attempt, next_attempt_at = NULL, state_since = now(),
           last_error_code = p_error
     WHERE consumer_id = c.id AND stream = p_stream;
    RETURN 'parked';
  END IF;
  UPDATE "public"."ekklesia_core_event_deferred_stream"
     SET attempts = attempt, next_attempt_at = p_now + "public"."ekklesia_core_event_backoff"(attempt),
         last_error_code = p_error
   WHERE consumer_id = c.id AND stream = p_stream;
  RETURN 'retrying';
END;
$$;
--> statement-breakpoint
-- Ends an automatic pause (ADR 0085 §5): `failing` once its backoff is due, `deferred-limit` once the
-- consumer is below the limit. Delivery resumes at the same event. An operator's pause ends only by
-- the operator's resume.
CREATE FUNCTION "ekklesia_core_event_resume"(p_consumer integer, p_generation bigint, p_now timestamptz)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state <> 'paused'
     OR (c.pause_reason = 'failing' AND (p_now IS NULL OR c.next_attempt_at IS NULL OR c.next_attempt_at > p_now))
     OR (c.pause_reason = 'deferred-limit'
         AND (SELECT count(*) FROM "public"."ekklesia_core_event_deferred_stream" WHERE consumer_id = c.id) >= 100)
     OR c.pause_reason = 'operator' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = c.paused_state, pause_reason = NULL, paused_state = NULL, state_since = now(),
         next_attempt_at = NULL
   WHERE id = c.id;
END;
$$;
--> statement-breakpoint
-- Reconciliation, step 1 (ADR 0075 §3): `state := reconciling` and `reconcileHead :=
-- pg_current_snapshot()`, checked for a restore. Allowed for a new or re-baselined consumer, an
-- expired one (paused by a bound included), or one an operator asked to reconcile. A reconciliation
-- already begun keeps its head, so a crashed one resumes.
CREATE FUNCTION "ekklesia_core_event_begin_reconciliation"(p_consumer integer, p_generation bigint)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  head pg_snapshot;
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state = 'reconciling' AND c.reconcile_head IS NOT NULL THEN
    RETURN c.reconcile_head::text;
  END IF;
  IF NOT (
       c.state = 'reconciling'
       OR (c.state = 'delivering'
           AND (c.reconcile_requested_at IS NOT NULL OR "public"."ekklesia_core_event_expired"(c.done_snapshot)))
       OR (c.state = 'paused' AND c.pause_reason IN ('failing', 'deferred-limit')
           AND "public"."ekklesia_core_event_expired"(c.done_snapshot))) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  head := "public"."ekklesia_core_event_checked_snapshot"();
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = 'reconciling', pause_reason = NULL, paused_state = NULL, reconcile_head = head,
         reconcile_requested_at = NULL, reconcile_attempts = 0, next_attempt_at = NULL,
         last_error_code = NULL, state_since = now()
   WHERE id = c.id;
  RETURN head::text;
END;
$$;
--> statement-breakpoint
-- The reconciler failed: retried with backoff, and nothing newer is delivered meanwhile (step 2).
CREATE FUNCTION "ekklesia_core_event_reconcile_failure"(
  p_consumer integer, p_generation bigint, p_error text, p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  IF p_error IS NULL OR p_error NOT IN ('reconciler-failed', 'reconciler-deadline') OR p_now IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state <> 'reconciling' OR c.reconcile_head IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET reconcile_attempts = reconcile_attempts + 1, last_error_code = p_error,
         next_attempt_at = p_now + "public"."ekklesia_core_event_backoff"(reconcile_attempts + 1)
   WHERE id = c.id;
  RETURN c.reconcile_attempts + 1;
END;
$$;
--> statement-breakpoint
-- Reconciliation, step 3: the reconciler resolved. `done := reconcileHead`, the window and every
-- deferred stream of this consumer cleared, and delivery resumes with events after the head.
CREATE FUNCTION "ekklesia_core_event_finish_reconciliation"(p_consumer integer, p_generation bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF c.state <> 'reconciling' OR c.reconcile_head IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  DELETE FROM "public"."ekklesia_core_event_deferred_stream" WHERE consumer_id = c.id;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = 'delivering', done_snapshot = reconcile_head, target_snapshot = NULL,
         window_key = NULL, reconcile_head = NULL, reconcile_attempts = 0,
         consecutive_failures = 0, next_attempt_at = NULL, last_error_code = NULL,
         state_since = now()
   WHERE id = c.id;
END;
$$;
--> statement-breakpoint
-- A scoped reconciliation of one `reconciliation-required` stream begins: it records the stream's
-- last committed version, which the reconciler's view will include (ADR 0075 §3).
CREATE FUNCTION "ekklesia_core_event_begin_stream_reconciliation"(
  p_consumer integer, p_generation bigint, p_stream text)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  head_version bigint;
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF NOT "public"."ekklesia_core_event_may_replay"(c) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  PERFORM 1 FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream AND state = 'reconciliation-required' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  SELECT coalesce(max(h.last_version), 0) INTO head_version
    FROM "public"."ekklesia_core_event_stream" AS h WHERE h.stream = p_stream;
  UPDATE "public"."ekklesia_core_event_deferred_stream"
     SET reconcile_through_version = greatest(head_version, through_version)
   WHERE consumer_id = c.id AND stream = p_stream;
  RETURN greatest(head_version, (SELECT through_version FROM "public"."ekklesia_core_event_deferred_stream"
                                  WHERE consumer_id = c.id AND stream = p_stream));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_event_stream_reconcile_failure"(
  p_consumer integer, p_generation bigint, p_stream text, p_error text, p_now timestamptz)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  IF p_error IS NULL OR p_error NOT IN ('reconciler-failed', 'reconciler-deadline') OR p_now IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  UPDATE "public"."ekklesia_core_event_deferred_stream"
     SET attempts = attempts + 1, last_error_code = p_error,
         next_attempt_at = p_now + "public"."ekklesia_core_event_backoff"(attempts + 1)
   WHERE consumer_id = c.id AND stream = p_stream AND state = 'reconciliation-required';
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
END;
$$;
--> statement-breakpoint
-- The scoped reconciler resolved. Versions up to the recorded one are covered and released; any the
-- main pass held since stay owed, and are replayed in order. Otherwise the row is deleted.
CREATE FUNCTION "ekklesia_core_event_finish_stream_reconciliation"(
  p_consumer integer, p_generation bigint, p_stream text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer"(p_consumer, p_generation);
  IF NOT "public"."ekklesia_core_event_may_replay"(c) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND OR d.state <> 'reconciliation-required' OR d.reconcile_through_version IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  IF d.through_version > d.reconcile_through_version THEN
    UPDATE "public"."ekklesia_core_event_deferred_stream"
       SET state = 'retrying', from_version = greatest(from_version, d.reconcile_through_version + 1),
           reconcile_through_version = NULL, attempts = 0, first_failure_at = now(),
           next_attempt_at = now(), state_since = now(), last_error_code = NULL
     WHERE consumer_id = c.id AND stream = p_stream;
  ELSE
    DELETE FROM "public"."ekklesia_core_event_deferred_stream" WHERE consumer_id = c.id AND stream = p_stream;
  END IF;
END;
$$;
--> statement-breakpoint
-- The fence of every transaction a reconciler runs (ADR 0020; ADR 0075 §3). Core calls it twice in
-- each one: unlocked when it begins, so a stale attempt fails at once, and locked (`p_lock`)
-- immediately before it commits, as `acknowledge` is for a handler. It refuses unless the claimer's
-- generation is current, the reconciliation it belongs to is still in progress, and it is still the
-- same attempt: for a consumer, `reconciling` with its head and `reconcile_attempts = p_attempt`; for
-- one stream (`p_stream`), its `reconciliation-required` row with the same `attempts`. Locked, it
-- takes a share lock on the consumer row (and the stream's row), held only through that commit, so
-- no transition (a failed attempt, the finish, a newer claim) can commit in between, and a stale
-- transaction never delays one for longer than its commit. A reconciler that overran its deadline,
-- whose attempt was retried, whose claim was lost, or whose reconciliation finished can therefore
-- commit nothing more. A read-only transaction, which cannot write, takes only the unlocked check.
-- This orders a reconciler's effects with the consumer's transitions; like every transition, it does
-- not authenticate the caller (ADR 0085 §4.4).
CREATE FUNCTION "ekklesia_core_event_reconcile_fence"(
  p_consumer integer, p_generation bigint, p_attempt integer, p_stream text, p_lock boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  current_stream boolean;
BEGIN
  IF p_attempt IS NULL OR p_lock IS NULL THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  IF p_lock THEN
    SELECT * INTO c FROM "public"."ekklesia_core_event_consumer"
     WHERE id = p_consumer AND generation = p_generation FOR SHARE;
  ELSE
    SELECT * INTO c FROM "public"."ekklesia_core_event_consumer"
     WHERE id = p_consumer AND generation = p_generation;
  END IF;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1F01');
  END IF;
  IF p_stream IS NULL THEN
    IF c.state <> 'reconciling' OR c.reconcile_head IS NULL OR c.reconcile_attempts <> p_attempt THEN
      PERFORM "public"."ekklesia_core_event_fail"('E1S01');
    END IF;
  ELSE
    IF NOT "public"."ekklesia_core_event_may_replay"(c) THEN
      PERFORM "public"."ekklesia_core_event_fail"('E1S01');
    END IF;
    IF p_lock THEN
      PERFORM 1 FROM "public"."ekklesia_core_event_deferred_stream"
       WHERE consumer_id = c.id AND stream = p_stream AND state = 'reconciliation-required'
         AND reconcile_through_version IS NOT NULL AND attempts = p_attempt
         FOR SHARE;
    ELSE
      PERFORM 1 FROM "public"."ekklesia_core_event_deferred_stream"
       WHERE consumer_id = c.id AND stream = p_stream AND state = 'reconciliation-required'
         AND reconcile_through_version IS NOT NULL AND attempts = p_attempt;
    END IF;
    current_stream := FOUND;
    IF NOT current_stream THEN
      PERFORM "public"."ekklesia_core_event_fail"('E1S01');
    END IF;
  END IF;
END;
$$;
--> statement-breakpoint
-- Records a retention snapshot (ADR 0075 §3), with the database's clock and check B, at most once
-- every five minutes. Returns whether it recorded one.
CREATE FUNCTION "ekklesia_core_event_record_retention_snapshot"() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  snapshot pg_snapshot;
BEGIN
  snapshot := "public"."ekklesia_core_event_checked_snapshot"();
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_retention_snapshot"
              WHERE recorded_at > now() - interval '5 minutes') THEN
    RETURN false;
  END IF;
  INSERT INTO "public"."ekklesia_core_event_retention_snapshot" (snapshot, recorded_at)
  VALUES (snapshot, now());
  RETURN true;
END;
$$;
--> statement-breakpoint
-- Retention (ADR 0075 §3): deletes, at most `p_limit` at a time, the events visible in the newest
-- retention snapshot older than the 90-day window, keeping every event a deferred stream still owes.
-- Before that, a deferred stream past the ceiling (the window again) becomes `reconciliation-required`,
-- audited; when any does, nothing is deleted in that run, so no event is released before its
-- conversion has committed. Fails closed on a detected restore. Returns the number deleted.
CREATE FUNCTION "ekklesia_core_event_prune"(p_limit integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
  converted boolean := false;
  horizon "public"."ekklesia_core_event_retention_snapshot";
  deleted bigint;
BEGIN
  -- Locks are always taken consumer rows first, then the delivery row, as every claimer transition
  -- takes them, so pruning never deadlocks with delivery.
  IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_delivery" WHERE id = 'singleton') THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1D01');
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_delivery"
              WHERE id = 'singleton' AND restore_detected_at IS NOT NULL) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1R01');
  END IF;
  FOR d IN
    SELECT * FROM "public"."ekklesia_core_event_deferred_stream"
     WHERE state IN ('retrying', 'parked') AND first_failure_at <= now() - interval '90 days'
     ORDER BY consumer_id, stream
  LOOP
    SELECT * INTO c FROM "public"."ekklesia_core_event_consumer" WHERE id = d.consumer_id FOR UPDATE;
    PERFORM "public"."ekklesia_core_event_convert"(c, d, 'time-ceiling', d.through_version);
    converted := true;
  END LOOP;
  IF converted THEN
    RETURN 0;
  END IF;
  PERFORM "public"."ekklesia_core_event_checked_snapshot"();
  SELECT * INTO horizon FROM "public"."ekklesia_core_event_retention_snapshot"
   WHERE recorded_at <= now() - interval '90 days' ORDER BY recorded_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  WITH doomed AS (
    SELECT e."position" FROM "public"."ekklesia_core_event" AS e
     WHERE e."xid" < pg_snapshot_xmax(horizon.snapshot)
       AND pg_visible_in_snapshot(e."xid", horizon.snapshot)
       AND NOT EXISTS (
             SELECT 1 FROM "public"."ekklesia_core_event_deferred_stream" AS o
              WHERE o.stream = e."stream"
                AND ((o.state IN ('retrying', 'parked')
                      AND e."stream_version" BETWEEN o.from_version AND o.through_version)
                  OR (o.state = 'reconciliation-required' AND o.reconcile_through_version IS NOT NULL
                      AND e."stream_version" > o.reconcile_through_version
                      AND e."stream_version" <= o.through_version)))
     ORDER BY e."position"
     LIMIT least(greatest(coalesce(p_limit, 1000), 1), 10000))
  DELETE FROM "public"."ekklesia_core_event" AS e USING doomed WHERE e."position" = doomed."position";
  GET DIAGNOSTICS deleted = ROW_COUNT;
  UPDATE "public"."ekklesia_core_event_delivery"
     SET pruned_through = horizon.snapshot
   WHERE id = 'singleton'
     AND (pruned_through IS NULL OR pg_snapshot_xmax(pruned_through) <= pg_snapshot_xmax(horizon.snapshot));
  DELETE FROM "public"."ekklesia_core_event_retention_snapshot" WHERE recorded_at < horizon.recorded_at;
  RETURN deleted;
END;
$$;
--> statement-breakpoint
-- Re-baseline (ADR 0075 §3, *Recovery*): one transaction that locks every consumer, rewrites every
-- committed event's `xid` to the frozen id 2, sends every consumer to reconcile (an operator's pause
-- is kept), clears deferred streams, retention snapshots, and `pruned_through`, takes a new
-- `latest_snapshot`, clears the restore marker, counts the re-baseline, and writes `events.rebaseline`.
-- `restore-detected` is the automatic reason, accepted only while a restore is actually detected
-- (the marker, or check B); an operator's reasons are accepted at any time, because re-baselining is
-- always safe. Returns the number of consumers sent to reconcile.
CREATE FUNCTION "ekklesia_core_event_rebaseline"(p_reason text, p_envelope jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  delivery "public"."ekklesia_core_event_delivery";
  current_snapshot pg_snapshot;
  detected boolean;
  consumers integer;
  rewritten bigint;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('restore-detected', 'restore', 'repair', 'other') THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1V01');
  END IF;
  -- Consumer rows first, then the delivery row: the order every other transition takes them in.
  PERFORM 1 FROM "public"."ekklesia_core_event_consumer" ORDER BY id FOR UPDATE;
  SELECT * INTO delivery FROM "public"."ekklesia_core_event_delivery" WHERE id = 'singleton' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1D01');
  END IF;
  SELECT s.snapshot,
         EXISTS (SELECT 1 FROM "public"."ekklesia_core_event" AS e WHERE e."xid" >= pg_snapshot_xmax(s.snapshot))
           OR coalesce(pg_snapshot_xmax(delivery.latest_snapshot) > pg_snapshot_xmax(s.snapshot), false)
    INTO current_snapshot, detected
    FROM (SELECT pg_current_snapshot() AS snapshot) AS s;
  detected := detected OR delivery.restore_detected_at IS NOT NULL;
  IF p_reason = 'restore-detected' AND NOT detected THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event" SET "xid" = '2'::xid8 WHERE "xid" <> '2'::xid8;
  GET DIAGNOSTICS rewritten = ROW_COUNT;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = CASE WHEN state = 'paused' AND pause_reason = 'operator' THEN 'paused' ELSE 'reconciling' END,
         pause_reason = CASE WHEN state = 'paused' AND pause_reason = 'operator' THEN 'operator' END,
         paused_state = CASE WHEN state = 'paused' AND pause_reason = 'operator' THEN 'reconciling' END,
         done_snapshot = NULL, target_snapshot = NULL, window_key = NULL, reconcile_head = NULL,
         reconcile_requested_at = NULL, reconcile_attempts = 0, consecutive_failures = 0,
         next_attempt_at = NULL, last_error_code = NULL, generation = generation + 1,
         state_since = now();
  GET DIAGNOSTICS consumers = ROW_COUNT;
  DELETE FROM "public"."ekklesia_core_event_deferred_stream";
  DELETE FROM "public"."ekklesia_core_event_retention_snapshot";
  UPDATE "public"."ekklesia_core_event_delivery"
     SET pruned_through = NULL, latest_snapshot = pg_current_snapshot(), restore_detected_at = NULL,
         rebaseline_count = rebaseline_count + 1
   WHERE id = 'singleton';
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, p_reason = 'restore-detected', 'events.rebaseline', 'installation', NULL, NULL,
    jsonb_build_object('reason', p_reason, 'consumers', consumers, 'events', rewritten));
  RETURN consumers;
END;
$$;
--> statement-breakpoint
-- Operator transitions (ADR 0075 §3, *Operator inspection*; ADR 0085 §4.6). An operator does not hold
-- the claim, so these are serialized with the dispatcher by the consumer's row lock rather than
-- fenced by a generation: each waits for the dispatcher's transaction in flight, and the
-- dispatcher's next transition sees the change (a fenced transition that no longer matches fails and
-- rolls back, handler effects included). Each needs its audit record, written here in the same
-- transaction. The record shows the change happened through Core's transition; it does not prove who
-- asked (ADR 0085 §4.6).
CREATE FUNCTION "ekklesia_core_event_lock_consumer_unfenced"(p_consumer integer)
RETURNS "ekklesia_core_event_consumer"
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  SELECT * INTO c FROM "public"."ekklesia_core_event_consumer" WHERE id = p_consumer FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1N01');
  END IF;
  RETURN c;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_event_operator_pause"(p_consumer integer, p_envelope jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer_unfenced"(p_consumer);
  IF c.state = 'paused' AND c.pause_reason = 'operator' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = 'paused', pause_reason = 'operator',
         paused_state = CASE WHEN c.state = 'paused' THEN c.paused_state ELSE c.state END,
         state_since = now(), next_attempt_at = NULL
   WHERE id = c.id;
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, false, 'events.consumer.pause', 'module', c.module_id, NULL,
    jsonb_build_object('subscription', c.subscription_id));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_event_operator_resume"(p_consumer integer, p_envelope jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer_unfenced"(p_consumer);
  IF c.state <> 'paused' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer"
     SET state = c.paused_state, pause_reason = NULL, paused_state = NULL, state_since = now(),
         consecutive_failures = 0, next_attempt_at = NULL
   WHERE id = c.id;
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, false, 'events.consumer.resume', 'module', c.module_id, NULL,
    jsonb_build_object('subscription', c.subscription_id, 'previousReason', c.pause_reason));
END;
$$;
--> statement-breakpoint
-- Retries a parked stream: back to `retrying` with a fresh budget, due now.
CREATE FUNCTION "ekklesia_core_event_operator_retry"(
  p_consumer integer, p_stream text, p_envelope jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer_unfenced"(p_consumer);
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1N01');
  END IF;
  IF d.state <> 'parked' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_deferred_stream"
     SET state = 'retrying', attempts = 0, first_failure_at = now(), next_attempt_at = now(),
         state_since = now()
   WHERE consumer_id = c.id AND stream = p_stream;
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, false, 'events.stream.retry', 'module', c.module_id,
    "public"."ekklesia_core_event_stream_account"(p_stream),
    jsonb_build_object('subscription', c.subscription_id, 'version', d.from_version));
END;
$$;
--> statement-breakpoint
-- Skips a parked stream's head event (ADR 0075 §3): only that one version, named by the operator so a
-- skip of a head that has since changed is refused. The `events.stream.skip` record is written here,
-- in the same transaction, whoever calls it (ADR 0085 §4.6); without it the skip cannot commit.
CREATE FUNCTION "ekklesia_core_event_operator_skip"(
  p_consumer integer, p_stream text, p_version bigint, p_envelope jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
  d "public"."ekklesia_core_event_deferred_stream";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer_unfenced"(p_consumer);
  SELECT * INTO d FROM "public"."ekklesia_core_event_deferred_stream"
   WHERE consumer_id = c.id AND stream = p_stream FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1N01');
  END IF;
  IF d.state <> 'parked' THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  IF p_version IS DISTINCT FROM d.from_version THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1W01');
  END IF;
  IF d.from_version >= d.through_version THEN
    DELETE FROM "public"."ekklesia_core_event_deferred_stream" WHERE consumer_id = c.id AND stream = p_stream;
  ELSE
    UPDATE "public"."ekklesia_core_event_deferred_stream" SET from_version = from_version + 1
     WHERE consumer_id = c.id AND stream = p_stream;
  END IF;
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, false, 'events.stream.skip', 'module', c.module_id,
    "public"."ekklesia_core_event_stream_account"(p_stream),
    jsonb_build_object('subscription', c.subscription_id, 'version', d.from_version));
END;
$$;
--> statement-breakpoint
-- Asks the dispatcher to reconcile a consumer before any newer event (ADR 0075 §3). Recorded here;
-- the claimer begins it.
CREATE FUNCTION "ekklesia_core_event_operator_reconcile"(p_consumer integer, p_envelope jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c "public"."ekklesia_core_event_consumer";
BEGIN
  c := "public"."ekklesia_core_event_lock_consumer_unfenced"(p_consumer);
  IF c.state = 'reconciling' OR (c.state = 'paused' AND c.paused_state = 'reconciling') THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1S01');
  END IF;
  UPDATE "public"."ekklesia_core_event_consumer" SET reconcile_requested_at = now() WHERE id = c.id;
  PERFORM "public"."ekklesia_core_event_audit"(
    p_envelope, false, 'events.consumer.reconcile', 'module', c.module_id, NULL,
    jsonb_build_object('subscription', c.subscription_id));
END;
$$;
--> statement-breakpoint
-- The retention snapshots refuse `TRUNCATE` like every other event-log table (ADR 0085 §3).
CREATE TRIGGER "ekklesia_core_event_retention_snapshot_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_event_retention_snapshot" FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_event_refuse_truncate"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_event_retention_snapshot" ENABLE ALWAYS TRIGGER "ekklesia_core_event_retention_snapshot_refuse_truncate";
--> statement-breakpoint
-- The delivery functions' digests, recorded as migration 0013 recorded the capture function's: the
-- protection check compares each with this release's constant and with what was recorded here
-- (ADR 0080 §6, layer 2; ADR 0085 §2.6). A replaced transition (a skip without its record, a defer
-- without its bound) is a protection problem. The digest table refuses writes, so its refusal is
-- lifted for this one insert, inside this migration.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_event_acknowledge(integer,bigint,text,bigint,boolean)'), ('ekklesia_core_event_audit(jsonb,boolean,text,text,text,text,jsonb)'), ('ekklesia_core_event_backoff(integer)'), ('ekklesia_core_event_begin_reconciliation(integer,bigint)'), ('ekklesia_core_event_begin_stream_reconciliation(integer,bigint,text)'), ('ekklesia_core_event_begin_window(integer,bigint)'), ('ekklesia_core_event_checked_snapshot()'), ('ekklesia_core_event_claim(integer)'), ('ekklesia_core_event_complete_window(integer,bigint)'), ('ekklesia_core_event_convert(ekklesia_core_event_consumer,ekklesia_core_event_deferred_stream,text,bigint)'), ('ekklesia_core_event_defer(integer,bigint,text,bigint,text,timestamp with time zone)'), ('ekklesia_core_event_expect_next(ekklesia_core_event_consumer,text,bigint)'), ('ekklesia_core_event_expired(pg_snapshot)'), ('ekklesia_core_event_extend_deferral(integer,bigint,text,bigint)'), ('ekklesia_core_event_fail(text)'), ('ekklesia_core_event_fence(integer,bigint)'), ('ekklesia_core_event_finish_reconciliation(integer,bigint)'), ('ekklesia_core_event_finish_stream_reconciliation(integer,bigint,text)'), ('ekklesia_core_event_lock_consumer(integer,bigint)'), ('ekklesia_core_event_lock_consumer_unfenced(integer)'), ('ekklesia_core_event_may_replay(ekklesia_core_event_consumer)'), ('ekklesia_core_event_next(ekklesia_core_event_consumer)'), ('ekklesia_core_event_operator_pause(integer,jsonb)'), ('ekklesia_core_event_operator_reconcile(integer,jsonb)'), ('ekklesia_core_event_operator_resume(integer,jsonb)'), ('ekklesia_core_event_operator_retry(integer,text,jsonb)'), ('ekklesia_core_event_operator_skip(integer,text,bigint,jsonb)'), ('ekklesia_core_event_prune(integer)'), ('ekklesia_core_event_rebaseline(text,jsonb)'), ('ekklesia_core_event_reconcile_failure(integer,bigint,text,timestamp with time zone)'), ('ekklesia_core_event_reconcile_fence(integer,bigint,integer,text,boolean)'), ('ekklesia_core_event_record_retention_snapshot()'), ('ekklesia_core_event_register_consumer(text,text)'), ('ekklesia_core_event_replay_acknowledge(integer,bigint,text,bigint)'), ('ekklesia_core_event_replay_failure(integer,bigint,text,bigint,text,timestamp with time zone)'), ('ekklesia_core_event_resume(integer,bigint,timestamp with time zone)'), ('ekklesia_core_event_stream_account(text)'), ('ekklesia_core_event_stream_reconcile_failure(integer,bigint,text,text,timestamp with time zone)')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
