-- Core's part of a module's transaction, as database functions (ADR 0153 §4, its second step).
--
-- Sometimes a module's change and one of Core's must both happen, or neither. Core runs its part on
-- the module's own connection (ADR 0096 §3). Until now that was SQL from the API with the shared
-- runtime role's rights. Each part is now one function that the owner role owns, so that a module's
-- own login (ADR 0153's next step) needs no right on any of Core's tables.
--
-- 1. The scope types that installed modules declare get a table. The API writes it when it starts.
--    A relationship grant's check needs them, and it runs in the database now.
-- 2. Each part has two forms:
--    - `..._as` takes the module's id. It is for an API whose modules share its database role, and only
--      the runtime role may execute it.
--    - The other takes the module from the marker on the login that opened the session, never from an
--      argument. It is for a module's own login. No role may execute it until those logins exist.
--    Acknowledging an event has no `..._as` form: migration 0014's functions, which act for any
--    consumer, are that form.
-- 3. The audit's protection check knows every new function by its digest, as it does the others.
--
-- No grant, record, or event changes.
CREATE TABLE "ekklesia_core_installed_scope_type" (
	"scope_type" text PRIMARY KEY NOT NULL,
	CONSTRAINT "ekklesia_core_installed_scope_type_check" CHECK (length("ekklesia_core_installed_scope_type"."scope_type") between 3 and 96)
);
--> statement-breakpoint
-- Which module's login opened this session. `session_user` can't be changed by SQL, not even inside a
-- function that runs with its owner's rights, and only a superuser can write a login's marker
-- (ADR 0153 §1). A session of any other role, the owner role's and a superuser's included, is refused.
CREATE FUNCTION "ekklesia_core_module_of_session"() RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  marker text;
  module text;
BEGIN
  SELECT shobj_description(r.oid, 'pg_authid') INTO marker
    FROM pg_roles AS r WHERE r.rolname = session_user;
  module := substring(marker FROM '; module=([a-z0-9-]+); ');
  IF module IS NULL OR marker <> 'ekklesia database role v1; purpose=module; module=' || module
                                 || '; database=' || current_database() THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = 'ekklesia module functions: this session is not signed in as a module';
  END IF;
  RETURN module;
END;
$$;
--> statement-breakpoint
-- A text's length as Core's code and a module's count it: in UTF-16 units, so a character above U+FFFF
-- counts as two. `length()` counts characters, and would accept text that no module may pass to Core.
CREATE FUNCTION "ekklesia_core_module_text_length"(p_text text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT length(p_text) + regexp_count(p_text, E'[\\U00010000-\\U0010ffff]');
$$;
--> statement-breakpoint
-- One relationship grant's record, in the module's transaction (ADR 0096 §6): the module is the actor,
-- and its source reference is never recorded. It also tells the capture triggers which change the
-- record describes, exactly as Core's writer does (`describedEntry`, core/src/audit/writer.ts). A scope
-- longer than a record holds is left out (#253): the grant's own row keeps it.
CREATE FUNCTION "ekklesia_core_module_grant_record"(
  p_module text, p_action text, p_grant uuid, p_account text, p_permission text, p_scope text)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM set_config('ekklesia.audit_attributed', 'on', true);
  PERFORM set_config('ekklesia.audit_described',
    (coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb
     || jsonb_build_array(jsonb_build_object(
          'action', p_action, 'target', p_grant, 'subject', p_account,
          'permission', p_permission, 'module', p_module)))::text, true);
  PERFORM "public"."ekklesia_core_security_audit_append"(jsonb_strip_nulls(jsonb_build_object(
    'source', 'core', 'category', 'authorization', 'action', p_action, 'actionVersion', 1,
    'outcome', 'succeeded', 'retentionClass', 'administrative',
    'actor', jsonb_build_object('kind', 'module', 'id', p_module),
    'target', jsonb_build_object('kind', 'grant', 'id', p_grant),
    'subjectAccountId', p_account, 'permissionId', p_permission,
    'scope', CASE WHEN "public"."ekklesia_core_module_text_length"(p_scope) <= 200 THEN p_scope END,
    'metadata', '{}'::jsonb)));
END;
$$;
--> statement-breakpoint
-- What both changes of a relationship grant check before anything else: whose grants these are, a source
-- reference and a scope within the contract's bounds (ADR 0096 §2), a wait no longer than Core's own, and
-- the one kind of transaction in which the checks hold (§3).
--
-- The two texts are held to exactly the rules of `sourceRefOf` and `scopeOf`
-- (core/src/authorization/relationship-grants.ts), so that a grant made here can be named there: their
-- lengths in UTF-16 units, and no whitespace at an end. Whitespace is what JavaScript's `trim()` removes,
-- not only the space that `btrim()` does.
CREATE FUNCTION "ekklesia_core_module_grant_check"(
  p_module text, p_source_ref text, p_scope text, p_wait_ms integer)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  space_at_an_end CONSTANT text := E'^[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]'
    || E'|[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]$';
BEGIN
  IF p_module IS NULL OR p_module !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' OR length(p_module) > 64
     OR p_source_ref IS NULL
     OR "public"."ekklesia_core_module_text_length"(p_source_ref) NOT BETWEEN 1 AND 128
     OR p_source_ref ~ E'[\\u0001-\\u001f\\u007f-\\u009f]' OR p_source_ref ~ space_at_an_end
     OR (p_scope IS NOT NULL
         AND ("public"."ekklesia_core_module_text_length"(p_scope) NOT BETWEEN 1 AND 256
              OR p_scope ~ space_at_an_end))
     OR p_wait_ms IS NULL OR p_wait_ms NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'ekklesia relationship grants: an argument is invalid';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = 'ekklesia relationship grants: the transaction must be read committed';
  END IF;
END;
$$;
--> statement-breakpoint
-- Gives a permission of the module's own because of a relationship it keeps (ADR 0076 §4, ADR 0096 §4),
-- with its record, or finds the one that already does. An expected refusal is an outcome, not an error,
-- and wrote nothing. Every wait ends after 10 seconds, or sooner if the caller asks; the setting is the
-- function's own, so the module's transaction keeps its `lock_timeout`.
CREATE FUNCTION "ekklesia_core_module_grant_create_as"(
  p_module text, p_account text, p_permission text, p_scope text, p_source_ref text,
  p_wait_ms integer)
RETURNS TABLE (outcome text, grant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET lock_timeout = '10s' AS $$
DECLARE
  stored_ref text;
  permission "public"."ekklesia_core_permission_record";
  wanted_type text;
BEGIN
  PERFORM "public"."ekklesia_core_module_grant_check"(p_module, p_source_ref, p_scope, p_wait_ms);
  IF p_account IS NULL OR p_permission IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'ekklesia relationship grants: an argument is invalid';
  END IF;
  -- A record holds a scope of at most 200 characters (#253).
  IF "public"."ekklesia_core_module_text_length"(p_scope) > 200 THEN
    RETURN QUERY SELECT 'scope-not-accepted'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM set_config('lock_timeout', p_wait_ms || 'ms', true);
  stored_ref := p_module || ':' || p_source_ref;

  -- Every write under one of the module's references, one after another: a revocation waits for a grant
  -- under it, and sees it. Then the grant store's lock of the same grant (`lockEquivalence`,
  -- core/src/authorization/store.ts): the same key, so an operator's change of it waits too.
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    'ekklesia.relationship-source'::text, stored_ref)::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    p_account, p_permission, p_scope, 'relationship'::text, stored_ref)::text, 0));
  -- Held to the end of the module's transaction, as every grant holds it (`lockPermissionRecords`,
  -- core/src/authorization/suspension.ts): the startup comparison and the operator's recovery wait for
  -- this commit, or this reads what they committed.
  LOCK TABLE "public"."ekklesia_core_permission_record" IN SHARE MODE;

  -- Only the module's own, recorded permission whose approved declaration allows it. No record is no
  -- approval.
  SELECT * INTO permission FROM "public"."ekklesia_core_permission_record" AS r
   WHERE r.permission_id = p_permission;
  IF NOT FOUND OR permission.module_id IS DISTINCT FROM p_module
     OR NOT permission.approved_relationship_grantable THEN
    RETURN QUERY SELECT 'not-relationship-grantable'::text, NULL::uuid;
    RETURN;
  END IF;
  -- Nothing it yields may be suspended (ADR 0076 §11): the permission, and what its approved `implies`
  -- reach through active records of the same owner (`yieldClosure`, core/src/authorization/delegation.ts).
  IF EXISTS (
    WITH RECURSIVE yielded (permission_id) AS (
      SELECT p_permission
      UNION
      SELECT implied.permission_id
        FROM yielded AS y
        JOIN "public"."ekklesia_core_permission_record" AS source
          ON source.permission_id = y.permission_id AND source.state = 'active'
        JOIN "public"."ekklesia_core_permission_record" AS implied
          ON implied.permission_id = ANY (source.approved_implies)
         AND implied.module_id IS NOT DISTINCT FROM source.module_id
    )
    SELECT 1 FROM yielded AS y
      JOIN "public"."ekklesia_core_permission_record" AS r ON r.permission_id = y.permission_id
     WHERE r.state <> 'active'
  ) THEN
    RETURN QUERY SELECT 'permission-suspended'::text, NULL::uuid;
    RETURN;
  END IF;
  -- A scope is `<type>:<id>`, of a type the approved declaration accepts and an installed module owns
  -- (ADR 0095 §3).
  IF p_scope IS NOT NULL THEN
    wanted_type := substring(p_scope FROM '^([^:]+):.');
    IF wanted_type IS NULL OR NOT wanted_type = ANY (permission.approved_scopes)
       OR NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_installed_scope_type" AS t
                       WHERE t.scope_type = wanted_type) THEN
      RETURN QUERY SELECT 'scope-not-accepted'::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_user" AS u WHERE u.id = p_account) THEN
    RETURN QUERY SELECT 'account-not-found'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT g.id INTO grant_id FROM "public"."ekklesia_core_grant" AS g
   WHERE g.user_id = p_account AND g.permission_id = p_permission
     AND g.scope IS NOT DISTINCT FROM p_scope
     AND g.source_kind = 'relationship' AND g.source_ref = stored_ref
     AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
   LIMIT 1;
  IF FOUND THEN
    outcome := 'existing';
    RETURN NEXT;
    RETURN;
  END IF;
  INSERT INTO "public"."ekklesia_core_grant" AS g
    (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
  VALUES (p_account, p_permission, p_scope, 'relationship', stored_ref, 'module', p_module)
  RETURNING g.id INTO grant_id;
  PERFORM "public"."ekklesia_core_module_grant_record"(
    p_module, 'grant.relationship.create', grant_id, p_account, p_permission, p_scope);
  outcome := 'created';
  RETURN NEXT;
END;
$$;
--> statement-breakpoint
-- Takes back the module's unrevoked grants under one of its references, only one permission's if it is
-- named, with a record for each, whatever their permissions' state or declarations now are
-- (ADR 0096 §4). Returns how many. A reference is the module's own by its namespace, so another
-- module's grants can't be named.
CREATE FUNCTION "ekklesia_core_module_grant_revoke_as"(
  p_module text, p_source_ref text, p_permission text, p_wait_ms integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET lock_timeout = '10s' AS $$
DECLARE
  stored_ref text;
  changed record;
  revoked integer := 0;
BEGIN
  PERFORM "public"."ekklesia_core_module_grant_check"(p_module, p_source_ref, NULL, p_wait_ms);
  PERFORM set_config('lock_timeout', p_wait_ms || 'ms', true);
  stored_ref := p_module || ':' || p_source_ref;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    'ekklesia.relationship-source'::text, stored_ref)::text, 0));
  -- Each grant's lock, in one order, so an operator's change of the same grant waits, and two
  -- revocations can't wait for each other.
  FOR changed IN
    SELECT DISTINCT g.user_id COLLATE "C" AS user_id, g.permission_id COLLATE "C" AS permission_id,
           g.scope COLLATE "C" AS scope
      FROM "public"."ekklesia_core_grant" AS g
     WHERE g.source_kind = 'relationship' AND g.source_ref = stored_ref AND g.revoked_at IS NULL
       AND (p_permission IS NULL OR g.permission_id = p_permission)
     ORDER BY 1, 2, 3
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
      changed.user_id, changed.permission_id, changed.scope, 'relationship'::text, stored_ref)::text, 0));
  END LOOP;
  FOR changed IN
    UPDATE "public"."ekklesia_core_grant" AS g
       SET revoked_at = now(), revoked_by_actor_type = 'module', revoked_by_actor_id = p_module
     WHERE g.source_kind = 'relationship' AND g.source_ref = stored_ref AND g.revoked_at IS NULL
       AND (p_permission IS NULL OR g.permission_id = p_permission)
    RETURNING g.id, g.user_id, g.permission_id, g.scope
  LOOP
    revoked := revoked + 1;
    PERFORM "public"."ekklesia_core_module_grant_record"(
      p_module, 'grant.relationship.revoke', changed.id, changed.user_id, changed.permission_id,
      changed.scope);
  END LOOP;
  RETURN revoked;
END;
$$;
--> statement-breakpoint
-- The state of up to 100 Accounts, for an event handler that must see what its own transaction will
-- commit against (ADR 0075 §2, ADR 0085 §6.3). Only a module that declares account events has a
-- consumer, and only such a module may ask. An Account without a row in the answer is absent.
CREATE FUNCTION "ekklesia_core_module_account_status_as"(p_module text, p_accounts text[])
RETURNS TABLE (account_id text, deactivated boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF p_accounts IS NULL OR cardinality(p_accounts) > 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'ekklesia account status: an argument is invalid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_consumer" AS c
                  WHERE c.module_id = p_module) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = 'ekklesia account status: this module declares no account events';
  END IF;
  RETURN QUERY
    SELECT u.id, EXISTS (SELECT 1 FROM "public"."ekklesia_core_account_status" AS s
                          WHERE s.user_id = u.id)
      FROM "public"."ekklesia_core_user" AS u WHERE u.id = ANY (p_accounts);
END;
$$;
--> statement-breakpoint
-- The forms for a module's own login. Each takes the module from the session and does nothing else.
CREATE FUNCTION "ekklesia_core_module_grant_create"(
  p_account text, p_permission text, p_scope text, p_source_ref text, p_wait_ms integer)
RETURNS TABLE (outcome text, grant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.outcome, g.grant_id FROM "public"."ekklesia_core_module_grant_create_as"(
    "public"."ekklesia_core_module_of_session"(), p_account, p_permission, p_scope, p_source_ref,
    p_wait_ms) AS g;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_module_grant_revoke"(
  p_source_ref text, p_permission text, p_wait_ms integer)
RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT "public"."ekklesia_core_module_grant_revoke_as"(
    "public"."ekklesia_core_module_of_session"(), p_source_ref, p_permission, p_wait_ms);
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_module_account_status"(p_accounts text[])
RETURNS TABLE (account_id text, deactivated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT s.account_id, s.deactivated FROM "public"."ekklesia_core_module_account_status_as"(
    "public"."ekklesia_core_module_of_session"(), p_accounts) AS s;
$$;
--> statement-breakpoint
-- A module's login acts only for its own consumers (ADR 0153 §4). A consumer's module never changes, so
-- no lock is needed to read it. Another module's is answered as if it didn't exist.
CREATE FUNCTION "ekklesia_core_module_own_consumer"(p_consumer integer) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "public"."ekklesia_core_event_consumer" AS c
                  WHERE c.id = p_consumer
                    AND c.module_id = "public"."ekklesia_core_module_of_session"()) THEN
    PERFORM "public"."ekklesia_core_event_fail"('E1N01');
  END IF;
END;
$$;
--> statement-breakpoint
-- The three delivery steps that commit with the module's own work (ADR 0085 §4): the acknowledgement of
-- an event its handler handled, in the main pass and in a replay, and a reconciliation's fence. Every
-- check stays in migration 0014's functions.
CREATE FUNCTION "ekklesia_core_module_event_acknowledge"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM "public"."ekklesia_core_module_own_consumer"(p_consumer);
  PERFORM "public"."ekklesia_core_event_acknowledge"(p_consumer, p_generation, p_stream, p_version, true);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_module_event_replay_acknowledge"(
  p_consumer integer, p_generation bigint, p_stream text, p_version bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM "public"."ekklesia_core_module_own_consumer"(p_consumer);
  PERFORM "public"."ekklesia_core_event_replay_acknowledge"(p_consumer, p_generation, p_stream, p_version);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ekklesia_core_module_event_reconcile_fence"(
  p_consumer integer, p_generation bigint, p_attempt integer, p_stream text, p_lock boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM "public"."ekklesia_core_module_own_consumer"(p_consumer);
  PERFORM "public"."ekklesia_core_event_reconcile_fence"(p_consumer, p_generation, p_attempt, p_stream, p_lock);
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_account_status(text[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_account_status_as(text,text[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_event_acknowledge(integer,bigint,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_event_reconcile_fence(integer,bigint,integer,text,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_event_replay_acknowledge(integer,bigint,text,bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_of_session() FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_own_consumer(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_check(text,text,text,integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_create(text,text,text,text,integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_create_as(text,text,text,text,text,integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_record(text,text,uuid,text,text,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_revoke(text,text,integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_grant_revoke_as(text,text,text,integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ekklesia_core_module_text_length(text) FROM PUBLIC;
--> statement-breakpoint
-- Each function's digest, for the protection check (ADR 0080 §6, layer 2). The table refuses every write
-- but a migration's, which lifts the refusal for this one insert.
ALTER TABLE "ekklesia_core_security_audit_function" DISABLE TRIGGER "ekklesia_core_security_audit_function_refuse_change";
--> statement-breakpoint
INSERT INTO "ekklesia_core_security_audit_function" ("name", "definition_sha256")
SELECT f.name, encode(sha256(convert_to(concat_ws(E'\n', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_function_result(p.oid), l.lanname, p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','), ''), p.prosrc), 'UTF8')), 'hex')
  FROM (VALUES ('ekklesia_core_module_account_status(text[])'), ('ekklesia_core_module_account_status_as(text,text[])'), ('ekklesia_core_module_event_acknowledge(integer,bigint,text,bigint)'), ('ekklesia_core_module_event_reconcile_fence(integer,bigint,integer,text,boolean)'), ('ekklesia_core_module_event_replay_acknowledge(integer,bigint,text,bigint)'), ('ekklesia_core_module_of_session()'), ('ekklesia_core_module_own_consumer(integer)'), ('ekklesia_core_module_grant_check(text,text,text,integer)'), ('ekklesia_core_module_grant_create(text,text,text,text,integer)'), ('ekklesia_core_module_grant_create_as(text,text,text,text,text,integer)'), ('ekklesia_core_module_grant_record(text,text,uuid,text,text,text)'), ('ekklesia_core_module_grant_revoke(text,text,integer)'), ('ekklesia_core_module_grant_revoke_as(text,text,text,integer)'), ('ekklesia_core_module_text_length(text)')) AS f(name)
  JOIN pg_proc AS p ON p.oid = to_regprocedure(f.name)
  JOIN pg_language AS l ON l.oid = p.prolang;
--> statement-breakpoint
ALTER TABLE "ekklesia_core_security_audit_function" ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_function_refuse_change";
