-- Relationship grants (ADR 0076 §4 and §9, ADR 0096; Stage 2 plan, task 18c).
--
-- 1. A permission record's approved and pending declarations gain the relationship-grant flag. An
--    existing record is not approved for it, whatever its module's manifest now says: only a review
--    approves it. The pending flag is read only while a declaration is pending, and null reads as
--    false; no constraint ties it to the pending columns, so an earlier release, which clears or
--    replaces a pending declaration without knowing it, still can.
-- 2. A grant's creating and revoking actor may be a module, and a module's relationship grants are
--    indexed by their source reference, by which it revokes them.
-- 3. The grant capture function (migration 0021's) describes a relationship grant's creation and
--    revocation only by its owning module's grant.relationship.create and .revoke records naming it,
--    and keeps its explicit grants' rules exactly. The permission-record capture function (migration
--    0022's) covers the flag: a reactivation may only narrow it, an acceptance takes exactly the
--    pending one, and anything else may only clear it. Both new digests are recorded.
--
-- Function owners, grants (EXECUTE revoked from PUBLIC), and triggers are kept by CREATE OR REPLACE.
ALTER TABLE "ekklesia_core_grant" DROP CONSTRAINT "ekklesia_core_grant_created_actor_type_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_grant" DROP CONSTRAINT "ekklesia_core_grant_revoked_actor_type_check";--> statement-breakpoint
ALTER TABLE "ekklesia_core_permission_record" ADD COLUMN "approved_relationship_grantable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ekklesia_core_permission_record" ADD COLUMN "pending_relationship_grantable" boolean;--> statement-breakpoint
CREATE INDEX "ekklesia_core_grant_module_source_ref_idx" ON "ekklesia_core_grant" USING btree ("source_ref") WHERE "ekklesia_core_grant"."source_kind" = 'relationship';--> statement-breakpoint
ALTER TABLE "ekklesia_core_grant" ADD CONSTRAINT "ekklesia_core_grant_created_actor_type_check" CHECK ("ekklesia_core_grant"."created_by_actor_type" in ('user', 'system', 'module'));--> statement-breakpoint
ALTER TABLE "ekklesia_core_grant" ADD CONSTRAINT "ekklesia_core_grant_revoked_actor_type_check" CHECK ("ekklesia_core_grant"."revoked_by_actor_type" is null or "ekklesia_core_grant"."revoked_by_actor_type" in ('user', 'system', 'module'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_capture_unattributed"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed record;
  row_key text;
  owner_id text;
  owning_module text;
  entries jsonb;
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    IF TG_OP = 'DELETE' THEN
      changed := OLD;
    ELSE
      changed := NEW;
    END IF;
    -- The key column only, read by name so one function serves keys of every type.
    row_key := to_jsonb(changed) ->> (CASE TG_TABLE_NAME
      WHEN 'ekklesia_core_platform_owner' THEN 'user_id'
      ELSE 'id'
    END);
    IF TG_TABLE_NAME = 'ekklesia_core_grant' AND (to_jsonb(changed) ->> 'source_kind') = 'relationship' THEN
      -- A relationship grant (ADR 0096 §6). The module whose namespace its source reference carries
      -- owns it. Only that module's grant.relationship.create, naming this grant, describes its
      -- creation by that module; only that module's grant.relationship.revoke, naming it, describes
      -- its revocation by that module, changing nothing else. An operator's or Core's grant.revoke
      -- naming it still describes a revocation by them (a start-fresh purge) or its removal, as
      -- before. No explicit grant's action describes anything else of it, and no relationship
      -- record describes an explicit grant.
      -- An earlier release's row may have no source reference at all: then no module owns it.
      owning_module := coalesce(split_part(to_jsonb(changed) ->> 'source_ref', ':', 1), '');
      entries := CASE WHEN ekklesia_core_security_audit_attributed()
        THEN coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb
        ELSE '[]'::jsonb END;
      IF (TG_OP = 'INSERT'
          AND owning_module <> ''
          AND NEW.created_by_actor_type = 'module' AND NEW.created_by_actor_id = owning_module
          AND NEW.revoked_at IS NULL
          AND entries @> jsonb_build_array(jsonb_build_object(
                'action', 'grant.relationship.create', 'target', row_key,
                'module', owning_module)))
        OR (TG_OP = 'UPDATE'
            AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
            AND (to_jsonb(OLD) - ARRAY['revoked_at', 'revoked_by_actor_type', 'revoked_by_actor_id'])
                = (to_jsonb(NEW) - ARRAY['revoked_at', 'revoked_by_actor_type', 'revoked_by_actor_id'])
            AND ((owning_module <> ''
                  AND NEW.revoked_by_actor_type = 'module' AND NEW.revoked_by_actor_id = owning_module
                  AND entries @> jsonb_build_array(jsonb_build_object(
                        'action', 'grant.relationship.revoke', 'target', row_key,
                        'module', owning_module)))
                 OR (NEW.revoked_by_actor_type IS DISTINCT FROM 'module'
                     AND ekklesia_core_security_audit_described(ARRAY['grant.revoke'], row_key, NULL))))
      THEN
        RETURN NULL;
      END IF;
      IF TG_OP = 'DELETE'
         AND ekklesia_core_security_audit_described(ARRAY['grant.revoke'], row_key, NULL) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME = 'ekklesia_core_grant' THEN
      -- An explicit grant: migration 0021's rule, unchanged.
      IF ekklesia_core_security_audit_described(ARRAY['grant.create', 'grant.revoke'], row_key, NULL)
         OR (TG_OP = 'UPDATE'
             AND (to_jsonb(OLD) - 'expires_at') = (to_jsonb(NEW) - 'expires_at')
             AND ekklesia_core_security_audit_described(ARRAY['grant.expiry.change'], row_key, NULL))
      THEN
        RETURN NULL;
      END IF;
    ELSE
      owner_id := CASE TG_TABLE_NAME
        WHEN 'ekklesia_core_platform_owner' THEN row_key
        ELSE to_jsonb(changed) ->> 'consumed_for_user_id'
      END;
      IF owner_id IS NOT NULL AND ekklesia_core_security_audit_described(
           ARRAY['platform_owner.grant', 'platform_owner.revoke'], NULL, owner_id) THEN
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
CREATE OR REPLACE FUNCTION "ekklesia_core_security_audit_capture_authorization"() RETURNS trigger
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
        -- A registration never approves relationship grants: a new permission's flag is held
        -- pending until the host operator accepts it (ADR 0096 §7).
        described := NOT NEW.approved_relationship_grantable
          AND entries @> jsonb_build_array(jsonb_build_object(
            'action', 'permission.registered', 'target', row_key, 'permission', row_key));
      ELSIF TG_OP = 'UPDATE' THEN
        IF OLD.state IN ('dormant', 'pending_review') AND NEW.state = 'active' THEN
          -- A return to active (ADR 0087 §8, ADR 0089): described only by permission.reactivate for
          -- this permission, and only in a session the host operator opened as the database's owner
          -- role. session_user is the role that logged in: SET ROLE and a SECURITY DEFINER function
          -- change current_user, never it, and only a superuser can change it. The owner is the role
          -- owning this table. The one record covers the state, the approved declaration, which may
          -- only narrow, and the pending one. Any other return to active stays unattributed.
          described := columns <@ ARRAY['state', 'approved_baseline', 'approved_scopes',
                                        'approved_implies', 'approved_description',
                                        'approved_module_version', 'approved_relationship_grantable',
                                        'pending_baseline', 'pending_scopes', 'pending_implies',
                                        'pending_description', 'pending_module_version',
                                        'pending_relationship_grantable']
            AND (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = session_user)
                IS NOT DISTINCT FROM
                (SELECT c.relowner FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID)
            AND NEW.approved_scopes <@ OLD.approved_scopes
            AND NEW.approved_implies <@ OLD.approved_implies
            AND (NOT NEW.approved_relationship_grantable OR OLD.approved_relationship_grantable)
            AND (CASE NEW.approved_baseline WHEN 'public' THEN 0 WHEN 'authenticated' THEN 1 ELSE 2 END)
                >= (CASE OLD.approved_baseline WHEN 'public' THEN 0 WHEN 'authenticated' THEN 1 ELSE 2 END)
            AND entries @> jsonb_build_array(jsonb_build_object(
                  'action', 'permission.reactivate', 'target', row_key, 'permission', row_key));
        ELSIF OLD.state = 'active' AND NEW.state = 'active' AND OLD.pending_baseline IS NOT NULL
              AND entries @> jsonb_build_array(jsonb_build_object(
                    'action', 'permission.declaration.accept', 'target', row_key,
                    'permission', row_key)) THEN
          -- An accepted expansion (ADR 0076 §11, ADR 0093): described only by
          -- permission.declaration.accept for this permission, only in a session the host operator
          -- opened as the database's owner role (session_user, as for a return to active), and only
          -- when the approved declaration becomes exactly the pending one and the pending one is
          -- cleared, the state staying active. Anything else stays unattributed.
          described := columns <@ ARRAY['approved_baseline', 'approved_scopes', 'approved_implies',
                                        'approved_description', 'approved_module_version',
                                        'approved_relationship_grantable',
                                        'pending_baseline', 'pending_scopes', 'pending_implies',
                                        'pending_description', 'pending_module_version',
                                        'pending_relationship_grantable']
            AND (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = session_user)
                IS NOT DISTINCT FROM
                (SELECT c.relowner FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID)
            AND NEW.approved_baseline = OLD.pending_baseline
            AND NEW.approved_scopes = OLD.pending_scopes
            AND NEW.approved_implies = OLD.pending_implies
            AND NEW.approved_description = OLD.pending_description
            AND NEW.approved_module_version IS NOT DISTINCT FROM OLD.pending_module_version
            -- The relationship-grant flag exactly as pending, a missing one being false (ADR 0096).
            AND NEW.approved_relationship_grantable = coalesce(OLD.pending_relationship_grantable, false)
            AND NEW.pending_baseline IS NULL AND NEW.pending_scopes IS NULL
            AND NEW.pending_implies IS NULL AND NEW.pending_description IS NULL
            -- The pending flag means nothing once no declaration is pending, so it need not be
            -- cleared: an earlier release's acceptance, which does not know it, is described too.
            AND NEW.pending_module_version IS NULL;
        ELSE
          -- Each part that changed is named by an action that changes that part (ADR 0087 §2): the
          -- state by the transition into it; the approved declaration by a narrowing; the pending one
          -- by whatever set, replaced, refreshed, or cleared it.
          described := columns <@ ARRAY['state', 'approved_baseline', 'approved_scopes',
                                        'approved_implies', 'approved_description',
                                        'approved_module_version', 'approved_relationship_grantable',
                                        'pending_baseline', 'pending_scopes', 'pending_implies',
                                        'pending_description', 'pending_module_version',
                                        'pending_relationship_grantable']
            -- The relationship-grant flag is approved only by a review, never here (ADR 0096 §7).
            AND (NOT NEW.approved_relationship_grantable OR OLD.approved_relationship_grantable)
            AND (NOT 'state' = ANY (columns) OR entries @> jsonb_build_array(jsonb_build_object(
                  'action', CASE NEW.state WHEN 'dormant' THEN 'permission.dormant'
                                           WHEN 'pending_review' THEN 'permission.returned'
                                           ELSE 'permission.state.unrecorded' END,
                  'target', row_key, 'permission', row_key)))
            AND (NOT columns && ARRAY['approved_baseline', 'approved_scopes', 'approved_implies',
                                      'approved_description', 'approved_module_version',
                                      'approved_relationship_grantable']
                 OR entries @> jsonb_build_array(jsonb_build_object(
                      'action', 'permission.declaration.narrowed', 'target', row_key,
                      'permission', row_key)))
            AND (NOT columns && ARRAY['pending_baseline', 'pending_scopes', 'pending_implies',
                                      'pending_description', 'pending_module_version',
                                      'pending_relationship_grantable']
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
                          OR NEW.pending_relationship_grantable IS DISTINCT FROM OLD.pending_relationship_grantable
                          THEN ARRAY['permission.returned', 'permission.declaration.expanded']
                        -- Only its description or module version: by a refresh, and nothing else.
                        ELSE ARRAY['permission.pending.refreshed']
                      END)));
        END IF;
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
-- The replaced functions' digests (ADR 0080 §6, layer 2), as migrations 0016, 0020, 0021, and 0022
-- recorded theirs: the digest table refuses every write but a migration's, which lifts its refusal
-- for these statements only.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_capture_unattributed()'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_capture_unattributed()');
--> statement-breakpoint
UPDATE "ekklesia_core_security_audit_function" AS r
   SET definition_sha256 = encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex'),
       recorded_at = now()
  FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
 WHERE r.name = 'ekklesia_core_security_audit_capture_authorization()'
   AND p.oid = to_regprocedure('ekklesia_core_security_audit_capture_authorization()');
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
