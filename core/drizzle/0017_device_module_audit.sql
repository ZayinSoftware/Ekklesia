CREATE TABLE "ekklesia_core_module_inventory" (
	"module_id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"blocked_reason" text,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_module_inventory_module_check" CHECK (length("ekklesia_core_module_inventory"."module_id") > 0),
	CONSTRAINT "ekklesia_core_module_inventory_version_check" CHECK (length("ekklesia_core_module_inventory"."version") > 0),
	CONSTRAINT "ekklesia_core_module_inventory_blocked_reason_check" CHECK ("blocked_reason" is null or "blocked_reason" in ('required_dependency_disabled', 'required_dependency_blocked', 'configuration_missing', 'configuration_invalid', 'secret_missing', 'storage_unavailable'))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_security_audit_baseline" (
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_security_audit_baseline_kind_key_pk" PRIMARY KEY("kind","key"),
	CONSTRAINT "ekklesia_core_security_audit_baseline_kind_check" CHECK ("ekklesia_core_security_audit_baseline"."kind" in ('device', 'module-decision'))
);
--> statement-breakpoint
-- The consistency baseline (ADR 0086 §5): the devices and module decisions that exist now, before
-- any record of their creation could exist, so the consistency check does not report them as
-- missing one. Taken once, here; the triggers below refuse every later change. Nothing created after
-- this migration can be added.
INSERT INTO "ekklesia_core_security_audit_baseline" ("kind", "key")
SELECT 'device', "id"::text FROM "ekklesia_core_device";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_baseline" ("kind", "key")
SELECT 'module-decision', "module_id" FROM "ekklesia_core_module_state";
--> statement-breakpoint
-- One sealed record of what was baselined: the counts and a digest of every key, which verification
-- compares with the table. Only when there is something to baseline, so a fresh installation has no
-- such record.
DO $$
DECLARE
  devices bigint;
  decisions bigint;
  digest text;
BEGIN
  SELECT count(*) FILTER (WHERE "kind" = 'device'),
         count(*) FILTER (WHERE "kind" = 'module-decision'),
         encode(sha256(convert_to(coalesce(string_agg("kind" || ':' || "key", E'\n' ORDER BY "kind", "key"), ''), 'UTF8')), 'hex')
    INTO devices, decisions, digest
    FROM "ekklesia_core_security_audit_baseline";
  IF devices + decisions > 0 THEN
    PERFORM ekklesia_core_security_audit_append(jsonb_build_object(
      'source', 'core', 'category', 'audit', 'action', 'audit.consistency.baseline',
      'actionVersion', 1, 'outcome', 'succeeded', 'retentionClass', 'administrative',
      'actor', jsonb_build_object('kind', 'operator'), 'authority', 'operator',
      'target', jsonb_build_object('kind', 'audit'),
      'metadata', jsonb_build_object('devices', devices, 'moduleDecisions', decisions, 'digest', digest)));
  END IF;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_baseline_refuse_change" BEFORE INSERT OR UPDATE OR DELETE ON "ekklesia_core_security_audit_baseline"
  FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_security_audit_baseline_refuse_truncate" BEFORE TRUNCATE ON "ekklesia_core_security_audit_baseline"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_refuse"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_baseline" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_baseline_refuse_change";--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_baseline" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_baseline_refuse_truncate";
--> statement-breakpoint
-- The device and module tables, and the inventory: any change Core's own services did not make and
-- record (ADR 0080 §5, ADR 0086 §4). The table, the operation, and the row's key only; never a column
-- value. An update that changes only `last_seen_at` or `updated_at` is operational and records
-- nothing. A row change is left to its service record when that record names the device, the pairing
-- request, or the module the row belongs to. The purge (ADR 0086 §1) describes deletions of pairing
-- requests only, and runs in a transaction of its own. No service truncates, so a TRUNCATE is always
-- recorded. Separate from 0012's function, which is unchanged.
CREATE FUNCTION "ekklesia_core_security_audit_capture_platform"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed jsonb;
  row_key text;
  owner_key text;
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    IF TG_OP = 'DELETE' THEN
      changed := to_jsonb(OLD);
    ELSE
      changed := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE'
       AND (to_jsonb(OLD) - 'last_seen_at' - 'updated_at') = (to_jsonb(NEW) - 'last_seen_at' - 'updated_at') THEN
      RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'ekklesia_core_device' THEN
      row_key := changed ->> 'id';
      IF ekklesia_core_security_audit_described(
           ARRAY['device.pairing.complete', 'device.revoke'], row_key, NULL) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_device_permission' THEN
      row_key := changed ->> 'id';
      IF ekklesia_core_security_audit_described(
           ARRAY['device.pairing.complete', 'device.permission.grant', 'device.permission.revoke',
                 'device.revoke'], changed ->> 'device_id', NULL) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_device_pairing_request' THEN
      row_key := changed ->> 'id';
      owner_key := changed ->> 'device_id';
      IF ekklesia_core_security_audit_described(
           ARRAY['device.pairing.request', 'device.pairing.approve'], row_key, NULL)
         OR (owner_key IS NOT NULL AND ekklesia_core_security_audit_described(
               ARRAY['device.pairing.complete'], owner_key, NULL))
         OR (TG_OP = 'DELETE' AND ekklesia_core_security_audit_described(
               ARRAY['device.pairing.purge'], NULL, NULL)) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_module_state' THEN
      row_key := changed ->> 'module_id';
      IF ekklesia_core_security_audit_described(
           ARRAY['module.enable', 'module.disable'], row_key, NULL) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_module_configuration' THEN
      -- The key's name is not a value: it is what the service record names too (ADR 0080 §3).
      row_key := (changed ->> 'module_id') || ':' || (changed ->> 'key');
      IF ekklesia_core_security_audit_described(
           ARRAY['module.configuration.change'], changed ->> 'module_id', NULL) THEN
        RETURN NULL;
      END IF;
    ELSE
      row_key := changed ->> 'module_id';
      IF ekklesia_core_security_audit_described(
           ARRAY['module.discovered', 'module.removed', 'module.version.changed', 'module.blocked',
                 'module.unblocked'], row_key, NULL) THEN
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
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_platform() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_device_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_device"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_device_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_device"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ENABLE ALWAYS TRIGGER "ekklesia_core_device_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ENABLE ALWAYS TRIGGER "ekklesia_core_device_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_device_permission_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_device_permission"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_device_permission_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_device_permission"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_permission" ENABLE ALWAYS TRIGGER "ekklesia_core_device_permission_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_permission" ENABLE ALWAYS TRIGGER "ekklesia_core_device_permission_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_device_pairing_request_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_device_pairing_request"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_device_pairing_request_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_device_pairing_request"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_pairing_request" ENABLE ALWAYS TRIGGER "ekklesia_core_device_pairing_request_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_pairing_request" ENABLE ALWAYS TRIGGER "ekklesia_core_device_pairing_request_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_module_state_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_module_state"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_module_state_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_module_state"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_state" ENABLE ALWAYS TRIGGER "ekklesia_core_module_state_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_state" ENABLE ALWAYS TRIGGER "ekklesia_core_module_state_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_module_configuration_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_module_configuration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_module_configuration_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_module_configuration"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_configuration" ENABLE ALWAYS TRIGGER "ekklesia_core_module_configuration_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_configuration" ENABLE ALWAYS TRIGGER "ekklesia_core_module_configuration_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_module_inventory_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_module_inventory"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_module_inventory_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_module_inventory"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_inventory" ENABLE ALWAYS TRIGGER "ekklesia_core_module_inventory_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_module_inventory" ENABLE ALWAYS TRIGGER "ekklesia_core_module_inventory_audit_capture_truncate";
--> statement-breakpoint
-- The new function's digest, recorded as migrations 0012 and 0015 recorded theirs (ADR 0080 §6,
-- layer 2). The digest table refuses writes, so its refusal is lifted for this one insert.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_security_audit_capture_platform()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
