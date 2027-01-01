-- Rooms, and one name for each device (ADR 0138 §1 to §3; Stage 2.6).
--
-- 1. Rooms: one flat, ordered list. A room is archived, never deleted, so its id keeps resolving.
-- 2. A device gains its kind (every device there is now is a screen), its room, and the key its name
--    is compared by. Its credential, permissions, and pairing are untouched: nothing is paired again.
-- 3. The key is unique among devices that are not revoked. Where several share a name now, the one
--    paired first takes the key; the others keep their names and no key, and Settings → Devices asks
--    for a new one. No name changes here.
-- 4. The device and module tables' capture function (migration 0017's) describes a device's change by
--    what changed: a name by device.rename, a room by device.move, a revocation by device.revoke, and
--    no longer any change by any of them. It covers rooms the same way. Its new digest is recorded.
-- 5. An audit record may name a room as what it is about.
--
-- An earlier release still runs on this database: it reads none of this, and a device it pairs has no
-- key. As after migrations 0021 and 0023, its audit check reports the replaced function as changed,
-- and its sealer waits until this release runs again.
CREATE TABLE "ekklesia_core_room" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "ekklesia_core_room_name_check" CHECK (length("ekklesia_core_room"."name") between 1 and 80),
	CONSTRAINT "ekklesia_core_room_position_check" CHECK ("ekklesia_core_room"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" DROP CONSTRAINT "ekklesia_core_security_audit_target_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ADD COLUMN "name_key" text;--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ADD COLUMN "kind" text DEFAULT 'screen' NOT NULL;--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ADD COLUMN "room_id" uuid;--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_pairing_request" ADD COLUMN "room_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_room_name_idx" ON "ekklesia_core_room" USING btree ("name_key") WHERE "ekklesia_core_room"."archived_at" is null;--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ADD CONSTRAINT "ekklesia_core_device_room_id_ekklesia_core_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."ekklesia_core_room"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ekklesia_core_device_pairing_request" ADD CONSTRAINT "ekklesia_core_device_pairing_request_room_id_ekklesia_core_room_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."ekklesia_core_room"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ekklesia_core_device_name_idx" ON "ekklesia_core_device" USING btree ("name_key") WHERE "ekklesia_core_device"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "ekklesia_core_device_room_idx" ON "ekklesia_core_device" USING btree ("room_id");--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ADD CONSTRAINT "ekklesia_core_device_kind_check" CHECK ("ekklesia_core_device"."kind" in ('screen', 'computer'));--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit" ADD CONSTRAINT "ekklesia_core_security_audit_target_check" CHECK (("ekklesia_core_security_audit"."target_kind" is null and "ekklesia_core_security_audit"."target_id" is null) or ("ekklesia_core_security_audit"."target_kind" in ('account', 'role', 'assignment', 'grant', 'permission', 'invitation', 'access-request', 'emergency-grant', 'appointment', 'custodianship-gap', 'device', 'pairing-request', 'room', 'module', 'module-configuration', 'installation', 'audit') and ("ekklesia_core_security_audit"."target_id" is null or length("ekklesia_core_security_audit"."target_id") between 1 and 200)));
--> statement-breakpoint
-- The keys of the devices there are now. `nameKeyOf` (core/src/devices/names.ts) is the same
-- expression, and a test holds the two together. The capture is lifted for this one statement: the
-- migration is the operator's own recorded run, and it changes no name.
ALTER TABLE "ekklesia_core_device" DISABLE TRIGGER "ekklesia_core_device_audit_capture";
--> statement-breakpoint
UPDATE "ekklesia_core_device" AS d
   SET "name_key" = first."key"
  FROM (SELECT "id", "key", row_number() OVER (PARTITION BY "key" ORDER BY "created_at", "id") AS "place"
          FROM (SELECT "id", "created_at",
                       normalize(casefold(btrim(regexp_replace(normalize("name", NFC) COLLATE "pg_unicode_fast", '\s+', ' ', 'g'))), NFC) AS "key"
                  FROM "ekklesia_core_device"
                 WHERE "revoked_at" IS NULL) AS live) AS first
 WHERE d."id" = first."id" AND first."place" = 1;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_device" ENABLE ALWAYS TRIGGER "ekklesia_core_device_audit_capture";
--> statement-breakpoint
-- As migration 0017's, for the device and module tables, and now rooms: any change Core's own services
-- did not make and record. The table, the operation, and the row's key only; never a column value.
-- Every group of columns an UPDATE changes must be named by its own record, so one recorded change
-- never covers another made beside it. An update that changes only `last_seen_at` or `updated_at`, or a
-- room's place in the list, is operational and records nothing. CREATE OR REPLACE keeps the owner, the
-- grants (EXECUTE revoked from PUBLIC), and the triggers.
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_capture_platform"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed jsonb;
  row_key text;
  owner_key text;
  columns text[];
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    IF TG_OP = 'DELETE' THEN
      changed := to_jsonb(OLD);
    ELSE
      changed := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE' THEN
      SELECT coalesce(array_agg(n.key ORDER BY n.key), '{}') INTO columns
        FROM jsonb_each(to_jsonb(NEW)) AS n
       WHERE n.value IS DISTINCT FROM to_jsonb(OLD) -> n.key
         AND n.key NOT IN ('last_seen_at', 'updated_at');
      IF cardinality(columns) = 0 THEN
        RETURN NULL;
      END IF;
    END IF;
    IF TG_TABLE_NAME = 'ekklesia_core_device' THEN
      row_key := changed ->> 'id';
      IF TG_OP = 'UPDATE' THEN
        IF columns <@ ARRAY['name', 'name_key', 'room_id', 'revoked_at', 'revoked_by_user_id']
           AND (NOT columns && ARRAY['name', 'name_key']
                OR ekklesia_core_security_audit_described(ARRAY['device.rename'], row_key, NULL))
           AND (NOT 'room_id' = ANY (columns)
                OR ekklesia_core_security_audit_described(ARRAY['device.move'], row_key, NULL))
           AND (NOT columns && ARRAY['revoked_at', 'revoked_by_user_id']
                OR ekklesia_core_security_audit_described(ARRAY['device.revoke'], row_key, NULL)) THEN
          RETURN NULL;
        END IF;
      ELSIF TG_OP = 'INSERT' AND ekklesia_core_security_audit_described(
           ARRAY['device.pairing.complete'], row_key, NULL) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_room' THEN
      row_key := changed ->> 'id';
      IF TG_OP = 'UPDATE' THEN
        -- The order is how the list is shown, not who may do what, so moving a room in it is
        -- operational. Archiving goes one way: a room that comes back is no service's change.
        IF columns <@ ARRAY['name', 'name_key', 'position', 'archived_at']
           AND (NOT columns && ARRAY['name', 'name_key']
                OR ekklesia_core_security_audit_described(ARRAY['room.rename'], row_key, NULL))
           AND (NOT 'archived_at' = ANY (columns)
                OR (to_jsonb(OLD) ->> 'archived_at' IS NULL
                    AND ekklesia_core_security_audit_described(ARRAY['room.archive'], row_key, NULL))) THEN
          RETURN NULL;
        END IF;
      ELSIF TG_OP = 'INSERT' AND ekklesia_core_security_audit_described(
           ARRAY['room.create'], row_key, NULL) THEN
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
CREATE CONSTRAINT TRIGGER "ekklesia_core_room_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_room"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_room_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_room"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_platform"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_room" ENABLE ALWAYS TRIGGER "ekklesia_core_room_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_room" ENABLE ALWAYS TRIGGER "ekklesia_core_room_audit_capture_truncate";
--> statement-breakpoint
-- The replaced function's digest (ADR 0080 §6, layer 2), as migrations 0021 to 0024 recorded theirs:
-- the digest table refuses every write but a migration's, which lifts its refusal for this one.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_capture_platform()'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_capture_platform()');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
