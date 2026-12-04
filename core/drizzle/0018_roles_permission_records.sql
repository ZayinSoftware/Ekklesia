CREATE TABLE "ekklesia_core_permission_record" (
	"permission_id" text PRIMARY KEY NOT NULL,
	"module_id" text,
	"state" text NOT NULL,
	"approved_baseline" text NOT NULL,
	"approved_scopes" text[] NOT NULL,
	"approved_implies" text[] NOT NULL,
	"approved_description" text NOT NULL,
	"approved_module_version" text,
	"pending_baseline" text,
	"pending_scopes" text[],
	"pending_implies" text[],
	"pending_description" text,
	"pending_module_version" text,
	"state_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ekklesia_core_permission_record_state_check" CHECK ("ekklesia_core_permission_record"."state" in ('active', 'dormant', 'pending_review')),
	CONSTRAINT "ekklesia_core_permission_record_approved_baseline_check" CHECK ("ekklesia_core_permission_record"."approved_baseline" in ('public', 'authenticated', 'restricted')),
	CONSTRAINT "ekklesia_core_permission_record_pending_check" CHECK (("ekklesia_core_permission_record"."pending_baseline" is null) = ("ekklesia_core_permission_record"."pending_scopes" is null)
        and ("ekklesia_core_permission_record"."pending_baseline" is null) = ("ekklesia_core_permission_record"."pending_implies" is null)
        and ("ekklesia_core_permission_record"."pending_baseline" is null) = ("ekklesia_core_permission_record"."pending_description" is null)
        and ("ekklesia_core_permission_record"."pending_baseline" is null or "ekklesia_core_permission_record"."pending_baseline" in ('public', 'authenticated', 'restricted'))
        and ("ekklesia_core_permission_record"."state" <> 'pending_review' or "ekklesia_core_permission_record"."pending_baseline" is not null)
        and ("ekklesia_core_permission_record"."state" <> 'dormant' or "ekklesia_core_permission_record"."pending_baseline" is null)),
	CONSTRAINT "ekklesia_core_permission_record_owner_check" CHECK (("ekklesia_core_permission_record"."module_id" is null) = ("ekklesia_core_permission_record"."approved_module_version" is null))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_role" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"scope_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_type" text NOT NULL,
	"created_by_actor_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by_actor_type" text,
	"archived_by_actor_id" text,
	CONSTRAINT "ekklesia_core_role_name_check" CHECK (length("ekklesia_core_role"."name") between 1 and 80 and "ekklesia_core_role"."name" = btrim("ekklesia_core_role"."name")),
	CONSTRAINT "ekklesia_core_role_description_check" CHECK (length("ekklesia_core_role"."description") <= 500),
	CONSTRAINT "ekklesia_core_role_scope_type_check" CHECK ("ekklesia_core_role"."scope_type" is null or length("ekklesia_core_role"."scope_type") between 3 and 96),
	CONSTRAINT "ekklesia_core_role_created_actor_type_check" CHECK ("ekklesia_core_role"."created_by_actor_type" in ('user', 'system')),
	CONSTRAINT "ekklesia_core_role_archived_check" CHECK (("ekklesia_core_role"."archived_at" is null) = ("ekklesia_core_role"."archived_by_actor_type" is null)
        and ("ekklesia_core_role"."archived_by_actor_type" is null or "ekklesia_core_role"."archived_by_actor_type" in ('user', 'system')))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_role_assignment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"role_id" uuid NOT NULL,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_type" text NOT NULL,
	"created_by_actor_id" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_type" text,
	"revoked_by_actor_id" text,
	CONSTRAINT "ekklesia_core_role_assignment_scope_check" CHECK ("ekklesia_core_role_assignment"."scope" is null or length("ekklesia_core_role_assignment"."scope") between 1 and 256),
	CONSTRAINT "ekklesia_core_role_assignment_created_actor_type_check" CHECK ("ekklesia_core_role_assignment"."created_by_actor_type" in ('user', 'system')),
	CONSTRAINT "ekklesia_core_role_assignment_revoked_check" CHECK (("ekklesia_core_role_assignment"."revoked_at" is null) = ("ekklesia_core_role_assignment"."revoked_by_actor_type" is null)
        and ("ekklesia_core_role_assignment"."revoked_by_actor_type" is null or "ekklesia_core_role_assignment"."revoked_by_actor_type" in ('user', 'system')))
);
--> statement-breakpoint
CREATE TABLE "ekklesia_core_role_permission" (
	"role_id" uuid NOT NULL,
	"permission_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by_actor_type" text NOT NULL,
	"added_by_actor_id" text,
	CONSTRAINT "ekklesia_core_role_permission_role_id_permission_id_pk" PRIMARY KEY("role_id","permission_id"),
	CONSTRAINT "ekklesia_core_role_permission_added_actor_type_check" CHECK ("ekklesia_core_role_permission"."added_by_actor_type" in ('user', 'system'))
);
--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_assignment" ADD CONSTRAINT "ekklesia_core_role_assignment_user_id_ekklesia_core_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."ekklesia_core_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_assignment" ADD CONSTRAINT "ekklesia_core_role_assignment_role_id_ekklesia_core_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."ekklesia_core_role"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_permission" ADD CONSTRAINT "ekklesia_core_role_permission_role_id_ekklesia_core_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."ekklesia_core_role"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ekklesia_core_permission_record_module_idx" ON "ekklesia_core_permission_record" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "ekklesia_core_role_assignment_user_idx" ON "ekklesia_core_role_assignment" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ekklesia_core_role_assignment_role_idx" ON "ekklesia_core_role_assignment" USING btree ("role_id");--> statement-breakpoint
-- Roles, role permissions, role assignments, and permission records: any change Core's own services
-- did not make and record (ADR 0080 §5, ADR 0087 §4). The table, the operation, and the row's key
-- only; never a column value, so never a role's name or description. A change is left to a service
-- record only when a record in this transaction names **exactly** that change: its action, the row's
-- owner, and, where the record names them, the permission and the kind of change. Every column group
-- an UPDATE changes must be named this way, so one recorded change never covers another made beside
-- it. An update that changes only `updated_at` (or, for a permission record, `state_changed_at`
-- with it) is operational and records nothing. No service truncates, so a TRUNCATE is always
-- recorded. Separate from 0012's and 0017's functions, which are unchanged.
CREATE FUNCTION "ekklesia_core_security_audit_capture_authorization"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed jsonb;
  row_key text;
  entries jsonb;
  columns text[];
  described boolean;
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
         AND n.key NOT IN ('updated_at', 'state_changed_at');
      IF cardinality(columns) = 0 THEN
        RETURN NULL;
      END IF;
    END IF;
    -- What this transaction's Core records name (ADR 0080 §5's list), when it is attributed at all.
    entries := CASE WHEN ekklesia_core_security_audit_attributed()
      THEN coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb
      ELSE '[]'::jsonb END;
    IF TG_TABLE_NAME = 'ekklesia_core_role' THEN
      row_key := changed ->> 'id';
      IF TG_OP = 'INSERT' THEN
        described := entries @> jsonb_build_array(jsonb_build_object(
          'action', 'role.create', 'target', row_key));
      ELSIF TG_OP = 'UPDATE' THEN
        described := columns <@ ARRAY['name', 'description', 'scope_type', 'archived_at',
                                      'archived_by_actor_type', 'archived_by_actor_id']
          AND (NOT 'name' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                'action', 'role.update', 'target', row_key, 'change', 'renamed')))
          AND (NOT 'description' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                'action', 'role.update', 'target', row_key, 'change', 'description-changed')))
          AND (NOT 'scope_type' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                'action', 'role.update', 'target', row_key, 'change', 'scope-type-changed')))
          AND (NOT columns && ARRAY['archived_at', 'archived_by_actor_type', 'archived_by_actor_id']
               OR entries @> jsonb_build_array(jsonb_build_object(
                    'action', CASE WHEN NEW.archived_at IS NULL THEN 'role.unarchive' ELSE 'role.archive' END,
                    'target', row_key)));
      ELSE
        described := false;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_role_permission' THEN
      row_key := (changed ->> 'role_id') || ':' || (changed ->> 'permission_id');
      -- Adding or removing one permission is named by its own role.update, and by nothing else: not
      -- by role.create, and not by a record naming another permission of the same role.
      described := TG_OP <> 'UPDATE' AND entries @> jsonb_build_array(jsonb_build_object(
        'action', 'role.update', 'target', changed ->> 'role_id',
        'permission', changed ->> 'permission_id',
        'change', CASE WHEN TG_OP = 'INSERT' THEN 'permission-added' ELSE 'permission-removed' END));
    ELSIF TG_TABLE_NAME = 'ekklesia_core_role_assignment' THEN
      row_key := changed ->> 'id';
      IF TG_OP = 'INSERT' THEN
        described := entries @> jsonb_build_array(jsonb_build_object(
          'action', 'role.assign', 'target', row_key));
      ELSIF TG_OP = 'UPDATE' THEN
        described := columns <@ ARRAY['revoked_at', 'revoked_by_actor_type', 'revoked_by_actor_id',
                                      'expires_at']
          AND (NOT columns && ARRAY['revoked_at', 'revoked_by_actor_type', 'revoked_by_actor_id']
               OR entries @> jsonb_build_array(jsonb_build_object(
                    'action', 'role.assignment.revoke', 'target', row_key)))
          AND (NOT 'expires_at' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                'action', 'role.assignment.expiry.change', 'target', row_key)));
      ELSE
        -- Only an Account's deletion removes an assignment, and no service records it yet (task 48).
        described := false;
      END IF;
    ELSE
      row_key := changed ->> 'permission_id';
      IF TG_OP = 'INSERT' THEN
        described := entries @> jsonb_build_array(jsonb_build_object(
          'action', 'permission.registered', 'target', row_key, 'permission', row_key));
      ELSIF TG_OP = 'UPDATE' THEN
        -- Each part that changed is named by an action that changes that part (ADR 0087 §2): the
        -- state by the transition into it; the approved declaration by a narrowing; the pending one
        -- by whatever set, replaced, refreshed, or cleared it.
        described := columns <@ ARRAY['state', 'approved_baseline', 'approved_scopes',
                                      'approved_implies', 'approved_description',
                                      'approved_module_version', 'pending_baseline',
                                      'pending_scopes', 'pending_implies', 'pending_description',
                                      'pending_module_version']
          AND (NOT 'state' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                'action', CASE NEW.state WHEN 'dormant' THEN 'permission.dormant'
                                         WHEN 'pending_review' THEN 'permission.returned'
                                         ELSE 'permission.state.unrecorded' END,
                'target', row_key, 'permission', row_key)))
          AND (NOT columns && ARRAY['approved_baseline', 'approved_scopes', 'approved_implies',
                                    'approved_description', 'approved_module_version']
               OR entries @> jsonb_build_array(jsonb_build_object(
                    'action', 'permission.declaration.narrowed', 'target', row_key,
                    'permission', row_key)))
          AND (NOT columns && ARRAY['pending_baseline', 'pending_scopes', 'pending_implies',
                                    'pending_description', 'pending_module_version']
               OR EXISTS (
                 SELECT 1 FROM jsonb_array_elements(entries) AS entry
                  WHERE entry ->> 'target' = row_key AND entry ->> 'permission' = row_key
                    AND entry ->> 'action' = ANY (CASE
                      -- Cleared: by going dormant, or by a withdrawn expansion.
                      WHEN NEW.pending_baseline IS NULL
                        THEN ARRAY['permission.dormant', 'permission.declaration.narrowed']
                      -- Its meaning changed: by a return or an expansion.
                      WHEN to_jsonb(NEW.pending_baseline) IS DISTINCT FROM to_jsonb(OLD.pending_baseline)
                        OR to_jsonb(NEW.pending_scopes) IS DISTINCT FROM to_jsonb(OLD.pending_scopes)
                        OR to_jsonb(NEW.pending_implies) IS DISTINCT FROM to_jsonb(OLD.pending_implies)
                        THEN ARRAY['permission.returned', 'permission.declaration.expanded']
                      -- Only its description or module version: by a refresh, and nothing else.
                      ELSE ARRAY['permission.pending.refreshed']
                    END)));
      ELSE
        described := false;
      END IF;
    END IF;
    IF described THEN
      RETURN NULL;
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
REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_capture_authorization() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_role_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_role"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_role_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_role"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_role" ENABLE ALWAYS TRIGGER "ekklesia_core_role_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_role" ENABLE ALWAYS TRIGGER "ekklesia_core_role_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_role_permission_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_role_permission"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_role_permission_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_role_permission"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_permission" ENABLE ALWAYS TRIGGER "ekklesia_core_role_permission_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_permission" ENABLE ALWAYS TRIGGER "ekklesia_core_role_permission_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_role_assignment_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_role_assignment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_role_assignment_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_role_assignment"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_assignment" ENABLE ALWAYS TRIGGER "ekklesia_core_role_assignment_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_role_assignment" ENABLE ALWAYS TRIGGER "ekklesia_core_role_assignment_audit_capture_truncate";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "ekklesia_core_permission_record_audit_capture" AFTER INSERT OR UPDATE OR DELETE ON "ekklesia_core_permission_record"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
CREATE TRIGGER "ekklesia_core_permission_record_audit_capture_truncate" AFTER TRUNCATE ON "ekklesia_core_permission_record"
  FOR EACH STATEMENT EXECUTE FUNCTION "ekklesia_core_security_audit_capture_authorization"();
--> statement-breakpoint
ALTER TABLE "ekklesia_core_permission_record" ENABLE ALWAYS TRIGGER "ekklesia_core_permission_record_audit_capture";--> statement-breakpoint
ALTER TABLE "ekklesia_core_permission_record" ENABLE ALWAYS TRIGGER "ekklesia_core_permission_record_audit_capture_truncate";
--> statement-breakpoint
-- The new function's digest, recorded as migrations 0012, 0015, and 0017 recorded theirs (ADR 0080
-- §6, layer 2). The digest table refuses writes, so its refusal is lifted for this one insert.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_security_audit_capture_authorization()')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
