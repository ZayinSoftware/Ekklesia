CREATE TABLE "ekklesia_core_installation" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"installation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_installation_singleton_check" CHECK ("ekklesia_core_installation"."id" = 'singleton')
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit" (
	"position" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ekklesia_core_security_audit_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" uuid NOT NULL,
	"xid" "xid8" NOT NULL,
	"envelope_version" smallint NOT NULL,
	"imported" boolean DEFAULT false NOT NULL,
	"source" text NOT NULL,
	"module_id" text,
	"category" text NOT NULL,
	"action" text NOT NULL,
	"action_version" integer NOT NULL,
	"outcome" text NOT NULL,
	"reason_code" text,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"authority" text,
	"actor_session_id" text,
	"operator_label" text,
	"operator_system_user" text,
	"target_kind" text,
	"target_id" text,
	"subject_account_id" text,
	"permission_id" text,
	"scope" text,
	"protection_level" text,
	"metadata" jsonb NOT NULL,
	"correlation_id" text,
	"caused_by" uuid,
	"client_network" "cidr",
	"client_kind" text,
	"retention_class" text NOT NULL,
	"idempotency_key" text,
	"occurred_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_envelope_check" CHECK ("ekklesia_core_security_audit"."envelope_version" = 1),
	CONSTRAINT "ekklesia_core_security_audit_source_check" CHECK (("ekklesia_core_security_audit"."source" = 'core' and "ekklesia_core_security_audit"."module_id" is null) or ("ekklesia_core_security_audit"."source" = 'module' and "ekklesia_core_security_audit"."module_id" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and "ekklesia_core_security_audit"."category" = 'module' and starts_with("ekklesia_core_security_audit"."action", "ekklesia_core_security_audit"."module_id" || '.'))),
	CONSTRAINT "ekklesia_core_security_audit_category_check" CHECK ("ekklesia_core_security_audit"."category" in ('authentication', 'account', 'administration', 'authorization', 'protected', 'emergency', 'enrollment', 'device', 'module', 'platform', 'audit')),
	CONSTRAINT "ekklesia_core_security_audit_action_check" CHECK ("ekklesia_core_security_audit"."action" ~ '^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$' and length("ekklesia_core_security_audit"."action") <= 128),
	CONSTRAINT "ekklesia_core_security_audit_action_version_check" CHECK ("ekklesia_core_security_audit"."action_version" between 1 and 1000),
	CONSTRAINT "ekklesia_core_security_audit_outcome_check" CHECK (("ekklesia_core_security_audit"."outcome" = 'succeeded' and "ekklesia_core_security_audit"."reason_code" is null) or ("ekklesia_core_security_audit"."outcome" in ('refused', 'failed') and "ekklesia_core_security_audit"."reason_code" ~ '^[a-z][a-z0-9-]{0,63}$')),
	CONSTRAINT "ekklesia_core_security_audit_actor_check" CHECK ("ekklesia_core_security_audit"."actor_kind" in ('account', 'device', 'operator', 'system', 'module', 'anonymous', 'database') and ("ekklesia_core_security_audit"."actor_id" is null or length("ekklesia_core_security_audit"."actor_id") between 1 and 200)),
	CONSTRAINT "ekklesia_core_security_audit_authority_check" CHECK ("ekklesia_core_security_audit"."authority" is null or "ekklesia_core_security_audit"."authority" in ('role', 'grant', 'relationship', 'request', 'emergency', 'recovery', 'setup', 'operator', 'self')),
	CONSTRAINT "ekklesia_core_security_audit_operator_check" CHECK (("ekklesia_core_security_audit"."operator_label" is null and "ekklesia_core_security_audit"."operator_system_user" is null) or ("ekklesia_core_security_audit"."actor_kind" = 'operator' and coalesce(length("ekklesia_core_security_audit"."operator_label"), 1) between 1 and 200 and coalesce(length("ekklesia_core_security_audit"."operator_system_user"), 1) between 1 and 200)),
	CONSTRAINT "ekklesia_core_security_audit_target_check" CHECK (("ekklesia_core_security_audit"."target_kind" is null and "ekklesia_core_security_audit"."target_id" is null) or ("ekklesia_core_security_audit"."target_kind" in ('account', 'role', 'assignment', 'grant', 'permission', 'invitation', 'access-request', 'emergency-grant', 'appointment', 'custodianship-gap', 'device', 'pairing-request', 'module', 'module-configuration', 'installation', 'audit') and ("ekklesia_core_security_audit"."target_id" is null or length("ekklesia_core_security_audit"."target_id") between 1 and 200))),
	CONSTRAINT "ekklesia_core_security_audit_identifiers_check" CHECK (("ekklesia_core_security_audit"."actor_session_id" is null or length("ekklesia_core_security_audit"."actor_session_id") between 1 and 200) and ("ekklesia_core_security_audit"."subject_account_id" is null or length("ekklesia_core_security_audit"."subject_account_id") between 1 and 200) and ("ekklesia_core_security_audit"."permission_id" is null or length("ekklesia_core_security_audit"."permission_id") between 1 and 200) and ("ekklesia_core_security_audit"."scope" is null or length("ekklesia_core_security_audit"."scope") between 1 and 200) and ("ekklesia_core_security_audit"."idempotency_key" is null or length("ekklesia_core_security_audit"."idempotency_key") between 1 and 200)),
	CONSTRAINT "ekklesia_core_security_audit_protection_level_check" CHECK ("ekklesia_core_security_audit"."protection_level" is null or "ekklesia_core_security_audit"."protection_level" in ('public', 'internal', 'sensitive', 'safeguarding')),
	CONSTRAINT "ekklesia_core_security_audit_metadata_check" CHECK (jsonb_typeof("ekklesia_core_security_audit"."metadata") = 'object' and octet_length("ekklesia_core_security_audit"."metadata"::text) <= 2048),
	CONSTRAINT "ekklesia_core_security_audit_correlation_check" CHECK ("ekklesia_core_security_audit"."correlation_id" is null or "ekklesia_core_security_audit"."correlation_id" ~ '^[A-Za-z0-9._:-]{1,64}$'),
	CONSTRAINT "ekklesia_core_security_audit_client_check" CHECK (("ekklesia_core_security_audit"."client_network" is null or (family("ekklesia_core_security_audit"."client_network") = 4 and masklen("ekklesia_core_security_audit"."client_network") = 24) or (family("ekklesia_core_security_audit"."client_network") = 6 and masklen("ekklesia_core_security_audit"."client_network") = 56)) and ("ekklesia_core_security_audit"."client_kind" is null or length("ekklesia_core_security_audit"."client_kind") between 1 and 64)),
	CONSTRAINT "ekklesia_core_security_audit_retention_check" CHECK ("ekklesia_core_security_audit"."retention_class" in ('routine', 'failure-detail', 'administrative', 'protected'))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit_function" (
	"name" text PRIMARY KEY NOT NULL,
	"definition_sha256" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_function_digest_check" CHECK ("ekklesia_core_security_audit_function"."definition_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit_link" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"record_id" uuid NOT NULL,
	"retention_class" text NOT NULL,
	"occurred_at" timestamp (6) with time zone NOT NULL,
	"record_hash" "bytea" NOT NULL,
	"prev_link_hash" "bytea" NOT NULL,
	"link_hash" "bytea" NOT NULL,
	"sealed_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_link_seq_check" CHECK ("ekklesia_core_security_audit_link"."seq" >= 1),
	CONSTRAINT "ekklesia_core_security_audit_link_hash_check" CHECK (octet_length("ekklesia_core_security_audit_link"."record_hash") = 32 and octet_length("ekklesia_core_security_audit_link"."prev_link_hash") = 32 and octet_length("ekklesia_core_security_audit_link"."link_hash") = 32),
	CONSTRAINT "ekklesia_core_security_audit_link_retention_check" CHECK ("ekklesia_core_security_audit_link"."retention_class" in ('routine', 'failure-detail', 'administrative', 'protected'))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit_sealer" (
	"reader" text PRIMARY KEY NOT NULL,
	"done_snapshot" "pg_snapshot",
	"target_snapshot" "pg_snapshot",
	"window_key" jsonb,
	"generation" bigint DEFAULT 0 NOT NULL,
	"latest_snapshot" "pg_snapshot",
	"restore_detected_at" timestamp with time zone,
	CONSTRAINT "ekklesia_core_security_audit_sealer_reader_check" CHECK ("ekklesia_core_security_audit_sealer"."reader" = 'sealer')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_security_audit_id_key" ON "ekklesia_core_security_audit" USING btree ("id");--> statement-breakpoint
CREATE INDEX "ekklesia_core_security_audit_xid_idx" ON "ekklesia_core_security_audit" USING btree ("xid");--> statement-breakpoint
CREATE INDEX "ekklesia_core_security_audit_subject_idx" ON "ekklesia_core_security_audit" USING btree ("subject_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_security_audit_idempotency_key" ON "ekklesia_core_security_audit" USING btree ("source",coalesce("module_id", ''),"idempotency_key") WHERE "ekklesia_core_security_audit"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_security_audit_link_record_key" ON "ekklesia_core_security_audit_link" USING btree ("record_id");
--> statement-breakpoint
-- The installation identifier (ADR 0077 §5): generated once, here, because the audit chain's first
-- link is derived from it (ADR 0080 §6).
INSERT INTO "ekklesia_core_installation" ("id", "installation_id") VALUES ('singleton', gen_random_uuid());
--> statement-breakpoint
-- The sealer's one progress row. It starts at the beginning of history (`1:1:`), so the first pass
-- seals every record already present, the imported ones included (Stage 2 plan, task 7).
INSERT INTO "ekklesia_core_security_audit_sealer" ("reader", "done_snapshot", "generation") VALUES ('sealer', '1:1:', 0);
--> statement-breakpoint
-- Refuses the statement that fired it (ADR 0080 §6, layer 2). The message names the operation and
-- the table only, never a value.
CREATE FUNCTION "ekklesia_core_security_audit_refuse"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ekklesia security audit: % on % is refused', TG_OP, TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
-- A record is inserted only by the append function, which sets this transaction-local flag around
-- its one insert. Like attribution (ADR 0080 §5), the flag is a cooperation signal, not a security
-- control: anything holding the database role can set it. It stops careless SQL and code that
-- would bypass the append function's validation.
CREATE FUNCTION "ekklesia_core_security_audit_guard_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ekklesia.security_audit_append', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ekklesia security audit: records are appended only through the append function';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- The one append function (ADR 0080 §1 and §7). It rejects unknown envelope fields and wrongly typed
-- values, assigns the id, the transaction id, and the time, and takes no lock shared with other
-- appends (§5). It embeds restore check A (ADR 0075 §3): an appending transaction visible in the
-- sealer's latest snapshot means the database was restored onto another cluster. The append still
-- succeeds, and sets the durable marker that stops the sealer. A `justification` is refused: it is
-- stored only once ADR 0081 can seal it (plan task 52).
CREATE FUNCTION "ekklesia_core_security_audit_append"(envelope jsonb) RETURNS uuid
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

  -- Restore check A (ADR 0075 §3; core/src/events/restore.ts, RESTORE_CHECK_A_EXPRESSION).
  SELECT s.latest_snapshot INTO latest_snapshot
    FROM "ekklesia_core_security_audit_sealer" AS s WHERE s.reader = 'sealer';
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
-- ADR 0080 §12: every row of the authorization audit, imported once and marked `imported`, because
-- the old table carried no integrity evidence. Each keeps its id, time, actor, subject, permission,
-- scope, and grant. The sealer's first pass seals them, in this order.
SELECT set_config('ekklesia.security_audit_append', 'on', true);
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit" (
  "id", "xid", "envelope_version", "imported", "source", "category", "action", "action_version",
  "outcome", "actor_kind", "actor_id", "target_kind", "target_id", "subject_account_id",
  "permission_id", "scope", "metadata", "retention_class", "occurred_at")
SELECT a."id", pg_current_xact_id(), 1, true, 'core', 'authorization', a."action", 1, 'succeeded',
       CASE a."actor_type" WHEN 'user' THEN 'account' ELSE 'system' END, nullif(a."actor_id", ''),
       CASE WHEN a."action" LIKE 'grant.%' THEN 'grant' ELSE 'account' END,
       CASE WHEN a."action" LIKE 'grant.%' THEN a."grant_id"::text ELSE nullif(a."subject_user_id", '') END,
       nullif(a."subject_user_id", ''), nullif(a."permission_id", ''), a."scope", '{}'::jsonb,
       'administrative', a."created_at"
  FROM "ekklesia_core_authorization_audit" AS a
 ORDER BY a."created_at", a."id";
--> statement-breakpoint
SELECT set_config('ekklesia.security_audit_append', 'off', true);
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_guard_insert" BEFORE INSERT ON "ekklesia_core_security_audit"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_guard_insert"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_refuse_change" BEFORE UPDATE OR DELETE ON "ekklesia_core_security_audit"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_link_refuse_change" BEFORE UPDATE OR DELETE ON "ekklesia_core_security_audit_link"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_link_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_link"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_installation_refuse_change" BEFORE INSERT OR UPDATE OR DELETE ON "ekklesia_core_installation"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_installation_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_installation"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_authorization_audit_refuse_change" BEFORE INSERT OR UPDATE OR DELETE ON "ekklesia_core_authorization_audit"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_authorization_audit_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_authorization_audit"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
-- The digest of each audit function as this migration created it (ADR 0080 §6, layer 2). The same
-- expression is `SECURITY_AUDIT_FUNCTION_DIGEST_SQL` in core/src/audit/integrity.ts.
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_security_audit_append(jsonb)'), ('ekklesia_core_security_audit_refuse()'), ('ekklesia_core_security_audit_guard_insert()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_function_refuse_change" BEFORE INSERT OR UPDATE OR DELETE ON "ekklesia_core_security_audit_function"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_function_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_function"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
-- Every audit trigger fires in every session, including one that sets
-- `session_replication_role = replica` (ADR 0080 §6, layer 2).
ALTER TABLE "ekklesia_core_security_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_guard_insert";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_link" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_link_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_link" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_link_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_installation" ENABLE ALWAYS TRIGGER "ekklesia_core_installation_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_installation" ENABLE ALWAYS TRIGGER "ekklesia_core_installation_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_authorization_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_authorization_audit_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_authorization_audit" ENABLE ALWAYS TRIGGER "ekklesia_core_authorization_audit_refuse_truncate";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_truncate";
