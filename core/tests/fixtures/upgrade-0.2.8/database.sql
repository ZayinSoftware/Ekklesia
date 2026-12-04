--
-- PostgreSQL database dump
--

\restrict eS5xo351neV07Fld11SsSy8zsDBBa1QGdMZwbQDJD3FizULgWI27WkRZguf7nQT

-- Dumped from database version 18.4
-- Dumped by pg_dump version 18.4

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: ekklesia_core_account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_account (
    id text NOT NULL,
    account_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL,
    access_token text,
    refresh_token text,
    id_token text,
    access_token_expires_at timestamp without time zone,
    refresh_token_expires_at timestamp without time zone,
    scope text,
    password text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone NOT NULL
);


--
-- Name: ekklesia_core_authorization_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_authorization_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    action text NOT NULL,
    actor_type text NOT NULL,
    actor_id text,
    subject_user_id text NOT NULL,
    permission_id text,
    scope text,
    grant_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ekklesia_core_authorization_audit_action_check CHECK ((action = ANY (ARRAY['grant.create'::text, 'grant.revoke'::text, 'platform_owner.grant'::text, 'platform_owner.revoke'::text]))),
    CONSTRAINT ekklesia_core_authorization_audit_actor_type_check CHECK ((actor_type = ANY (ARRAY['user'::text, 'system'::text]))),
    CONSTRAINT ekklesia_core_authorization_audit_scope_check CHECK (((scope IS NULL) OR (length(scope) > 0)))
);


--
-- Name: ekklesia_core_dashboard_group; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_dashboard_group (
    id text NOT NULL,
    label text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    icon text,
    CONSTRAINT ekklesia_core_dashboard_group_icon_check CHECK (((icon IS NULL) OR (icon ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text))),
    CONSTRAINT ekklesia_core_dashboard_group_id_check CHECK ((length(id) > 0)),
    CONSTRAINT ekklesia_core_dashboard_group_label_check CHECK ((length(btrim(label)) > 0))
);


--
-- Name: ekklesia_core_dashboard_placement; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_dashboard_placement (
    module_id text NOT NULL,
    group_id text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ekklesia_core_dashboard_placement_module_check CHECK ((length(module_id) > 0))
);


--
-- Name: ekklesia_core_device; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_device (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    credential_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by_user_id text,
    last_seen_at timestamp with time zone,
    revoked_at timestamp with time zone,
    revoked_by_user_id text,
    CONSTRAINT ekklesia_core_device_credential_hash_check CHECK ((length(credential_hash) = 64)),
    CONSTRAINT ekklesia_core_device_name_check CHECK (((length(name) >= 1) AND (length(name) <= 128)))
);


--
-- Name: ekklesia_core_device_pairing_request; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_device_pairing_request (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    claim_secret_hash text NOT NULL,
    module_id text,
    permission_id text,
    state text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    device_name text,
    approved_at timestamp with time zone,
    approved_by_user_id text,
    consumed_at timestamp with time zone,
    device_id uuid,
    CONSTRAINT ekklesia_core_device_pairing_claim_hash_check CHECK ((length(claim_secret_hash) = 64)),
    CONSTRAINT ekklesia_core_device_pairing_code_check CHECK ((code ~ '^[0-9]{6}$'::text)),
    CONSTRAINT ekklesia_core_device_pairing_module_check CHECK (((module_id IS NULL) = (permission_id IS NULL))),
    CONSTRAINT ekklesia_core_device_pairing_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'approved'::text, 'consumed'::text])))
);


--
-- Name: ekklesia_core_device_permission; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_device_permission (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    device_id uuid NOT NULL,
    permission_id text NOT NULL,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    granted_by_user_id text,
    revoked_at timestamp with time zone,
    CONSTRAINT ekklesia_core_device_permission_id_check CHECK (((length(permission_id) >= 1) AND (length(permission_id) <= 128)))
);


--
-- Name: ekklesia_core_grant; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_grant (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    permission_id text NOT NULL,
    scope text,
    source_kind text NOT NULL,
    source_ref text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by_actor_type text NOT NULL,
    created_by_actor_id text,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    revoked_by_actor_type text,
    revoked_by_actor_id text,
    CONSTRAINT ekklesia_core_grant_created_actor_type_check CHECK ((created_by_actor_type = ANY (ARRAY['user'::text, 'system'::text]))),
    CONSTRAINT ekklesia_core_grant_revoked_actor_type_check CHECK (((revoked_by_actor_type IS NULL) OR (revoked_by_actor_type = ANY (ARRAY['user'::text, 'system'::text])))),
    CONSTRAINT ekklesia_core_grant_source_kind_check CHECK ((source_kind = ANY (ARRAY['explicit'::text, 'relationship'::text])))
);


--
-- Name: ekklesia_core_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_migrations (
    applied_order bigint NOT NULL,
    identity text NOT NULL,
    module_id text NOT NULL,
    migration_tag text NOT NULL,
    migration_index integer NOT NULL,
    checksum text NOT NULL,
    applied_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: ekklesia_core_migrations_applied_order_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.ekklesia_core_migrations ALTER COLUMN applied_order ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.ekklesia_core_migrations_applied_order_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: ekklesia_core_module_configuration; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_module_configuration (
    module_id text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ekklesia_core_module_configuration_key_check CHECK ((length(key) > 0)),
    CONSTRAINT ekklesia_core_module_configuration_module_check CHECK ((length(module_id) > 0)),
    CONSTRAINT ekklesia_core_module_configuration_value_check CHECK ((length(value) <= 2048))
);


--
-- Name: ekklesia_core_module_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_module_state (
    module_id text NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ekklesia_core_module_state_module_check CHECK ((length(module_id) > 0))
);


--
-- Name: ekklesia_core_platform_owner; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_platform_owner (
    user_id text NOT NULL,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    granted_by_actor_type text NOT NULL,
    granted_by_actor_id text,
    revoked_at timestamp with time zone,
    revoked_by_actor_type text,
    revoked_by_actor_id text,
    CONSTRAINT ekklesia_core_platform_owner_granted_actor_type_check CHECK ((granted_by_actor_type = ANY (ARRAY['user'::text, 'system'::text]))),
    CONSTRAINT ekklesia_core_platform_owner_revoked_actor_type_check CHECK (((revoked_by_actor_type IS NULL) OR (revoked_by_actor_type = ANY (ARRAY['user'::text, 'system'::text]))))
);


--
-- Name: ekklesia_core_platform_owner_bootstrap; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_platform_owner_bootstrap (
    id text NOT NULL,
    consumed_at timestamp with time zone DEFAULT now() NOT NULL,
    consumed_for_user_id text,
    CONSTRAINT ekklesia_core_platform_owner_bootstrap_singleton_check CHECK ((id = 'singleton'::text))
);


--
-- Name: ekklesia_core_session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_session (
    id text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    token text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone NOT NULL,
    ip_address text,
    user_agent text,
    user_id text NOT NULL
);


--
-- Name: ekklesia_core_user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_user (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    email_verified boolean DEFAULT false NOT NULL,
    image text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: ekklesia_core_user_preference; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_user_preference (
    user_id text NOT NULL,
    appearance text,
    motion text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ekklesia_core_user_preference_appearance_check CHECK (((appearance IS NULL) OR (appearance = ANY (ARRAY['system'::text, 'light'::text, 'dark'::text])))),
    CONSTRAINT ekklesia_core_user_preference_motion_check CHECK (((motion IS NULL) OR (motion = ANY (ARRAY['system'::text, 'reduce'::text, 'allow'::text]))))
);


--
-- Name: ekklesia_core_verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ekklesia_core_verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: signage_channel_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_channel_groups (
    id uuid NOT NULL,
    name text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: signage_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_channels (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_channels_key_check CHECK ((key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text))
);


--
-- Name: signage_image_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_image_assets (
    id uuid NOT NULL,
    content_sha256 text NOT NULL,
    display_name text NOT NULL,
    original_filename text NOT NULL,
    original_object_key text NOT NULL,
    original_content_type text NOT NULL,
    original_byte_size bigint NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    encoded_width integer NOT NULL,
    encoded_height integer NOT NULL,
    orientation integer,
    has_alpha boolean DEFAULT false NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    failure_code text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_image_assets_dimensions_check CHECK (((width > 0) AND (height > 0) AND (encoded_width > 0) AND (encoded_height > 0))),
    CONSTRAINT signage_image_assets_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'ready'::text, 'failed'::text])))
);


--
-- Name: signage_image_renditions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_image_renditions (
    id uuid NOT NULL,
    asset_id uuid NOT NULL,
    kind text NOT NULL,
    object_key text NOT NULL,
    content_type text NOT NULL,
    content_sha256 text NOT NULL,
    byte_size bigint NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_image_renditions_kind_check CHECK ((kind = ANY (ARRAY['display'::text, 'thumbnail'::text])))
);


--
-- Name: signage_playback_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_playback_states (
    group_id uuid NOT NULL,
    active_timeline_id uuid,
    pending_timeline_id uuid,
    pending_requested_at timestamp with time zone,
    current_selection_id uuid,
    current_slot_id uuid,
    slot_started_at timestamp with time zone,
    slot_deadline_at timestamp with time zone,
    paused_remaining_ms integer,
    paused boolean DEFAULT false NOT NULL,
    blackout boolean DEFAULT false NOT NULL,
    static_asset_id uuid,
    scheduled_timeline_id uuid,
    scheduled_activation_at timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    next_sequence bigint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_playback_states_remaining_check CHECK (((paused_remaining_ms IS NULL) OR (paused_remaining_ms >= 0))),
    CONSTRAINT signage_playback_states_window_check CHECK (((slot_started_at IS NULL) OR (slot_deadline_at IS NULL) OR (slot_started_at <= slot_deadline_at)))
);


--
-- Name: signage_provider_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_provider_sources (
    id uuid NOT NULL,
    timeline_id uuid NOT NULL,
    provider_id text NOT NULL,
    source_id text NOT NULL,
    label text NOT NULL,
    selection_scope text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: signage_selection_variants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_selection_variants (
    id uuid NOT NULL,
    selection_id uuid NOT NULL,
    audience_key text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    payload jsonb NOT NULL
);


--
-- Name: signage_selections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_selections (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    sequence bigint NOT NULL,
    timeline_id uuid,
    slot_id uuid,
    selection_scope text,
    provider_id text NOT NULL,
    item_id text NOT NULL,
    item_revision text NOT NULL,
    renderer_contribution_id text,
    renderer_contribution_version text,
    presentation jsonb,
    duration_ms integer NOT NULL,
    resolved_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    deadline_at timestamp with time zone,
    available_until timestamp with time zone,
    withdrawn boolean DEFAULT false NOT NULL,
    stale boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    CONSTRAINT signage_selections_duration_check CHECK ((duration_ms > 0))
);


--
-- Name: signage_timeline_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_timeline_slots (
    id uuid NOT NULL,
    timeline_id uuid NOT NULL,
    "position" integer NOT NULL,
    kind text NOT NULL,
    source_id uuid,
    provider_id text,
    item_id text,
    enabled boolean DEFAULT true NOT NULL,
    duration_override_ms integer,
    eligible_from timestamp with time zone,
    eligible_until timestamp with time zone,
    background_mode text,
    background_color text,
    background_darkened boolean,
    blur_pixels integer,
    foreground_shadow boolean,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_timeline_slots_background_check CHECK (((background_mode IS NULL) OR (background_mode = ANY (ARRAY['blurred'::text, 'solid'::text, 'black'::text])))),
    CONSTRAINT signage_timeline_slots_duration_check CHECK (((duration_override_ms IS NULL) OR (duration_override_ms > 0))),
    CONSTRAINT signage_timeline_slots_eligibility_check CHECK (((eligible_from IS NULL) OR (eligible_until IS NULL) OR (eligible_from < eligible_until))),
    CONSTRAINT signage_timeline_slots_kind_check CHECK ((kind = ANY (ARRAY['provider-source'::text, 'pinned-item'::text]))),
    CONSTRAINT signage_timeline_slots_position_check CHECK (("position" >= 0)),
    CONSTRAINT signage_timeline_slots_reference_check CHECK ((((kind = 'provider-source'::text) AND (source_id IS NOT NULL) AND (provider_id IS NULL) AND (item_id IS NULL)) OR ((kind = 'pinned-item'::text) AND (source_id IS NULL) AND (provider_id IS NOT NULL) AND (item_id IS NOT NULL))))
);


--
-- Name: signage_timelines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_timelines (
    id uuid NOT NULL,
    name text NOT NULL,
    description text,
    eligible_from timestamp with time zone,
    eligible_until timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT signage_timelines_eligibility_check CHECK (((eligible_from IS NULL) OR (eligible_until IS NULL) OR (eligible_from < eligible_until)))
);


--
-- Name: signage_viewers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signage_viewers (
    id uuid NOT NULL,
    viewer_key text NOT NULL,
    name text NOT NULL,
    device_id text,
    channel_id uuid,
    last_seen_at timestamp with time zone,
    reported_timeline_id uuid,
    reported_selection_id uuid,
    reported_provider_id text,
    reported_contribution_id text,
    reported_playback_revision integer,
    offline_ready boolean DEFAULT false NOT NULL,
    cached_asset_count integer DEFAULT 0 NOT NULL,
    last_error_code text,
    last_error_detail text,
    last_error_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Data for Name: ekklesia_core_account; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('3QZVxA6e1LTPqKvl48X1jyapBWFZnJ3B', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'credential', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL, NULL, NULL, '73f781fb5dc2766e01e17156d80200f8:3e89ce2e2c35c4d52a8b0b89539cfa8dfae4f064252156ddca58742350d49f0c2df775696cdd3d712aa3a145ccd05fda8d9e4a2f3496ff2a5fa5f9a1779623de', '2026-11-10 23:37:51.897', '2026-11-10 23:37:51.897');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('jE0k9QFEOwZwkCMoOTjEjBfeA5YyvV79', '8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', 'credential', '8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', NULL, NULL, NULL, NULL, NULL, NULL, '73142b5bdbe8c20cc0c24368cd03902f:6b5e51f412584c587f8e1e6efc5fb2ded59ed56418a46e3dfc00a75494cf82bb2929cc2ca505420cc82b96a6d5ab184d1dbb37847832ff0f9f1f483d4faf5890', '2026-11-10 23:37:54.047', '2026-11-10 23:37:54.047');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('zieMDwe24t4fkW7DCkjWc4e5XqY6iy8P', 'yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', 'credential', 'yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', NULL, NULL, NULL, NULL, NULL, NULL, '16ccde4c36573d7d4c706b65f0d4df2c:86271a4660e21268c57ec16ba6066919002297bb934b31e1077a240ba6b0d0c7bb0034d167653edb1016e2bb89c46ea84690ad1d9d42d7236c89b6e3858153b1', '2026-11-10 23:37:54.342', '2026-11-10 23:37:54.342');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('BQr303Wx1jVp2PWzgXxNyq4DQ3djc5MP', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'credential', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', NULL, NULL, NULL, NULL, NULL, NULL, 'bc84b5ec2497a25dc1567545ad80a35f:a57926663425bb5cecf04f5d76aac2381763ce7e89f722b6884148e2bcf3d41b043adb2c9df8ffc02c15fbfdd9a81f92e354ab3d9b2e042c53b04e887f2f9e87', '2026-11-10 23:37:54.619', '2026-11-10 23:37:54.619');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('nWcEhxP7e9gcCwRAzMpjdba2rrL3Ku7Y', 'ndALs6GYOmh8XVBHf7pIcGkVx38zJafq', 'credential', 'ndALs6GYOmh8XVBHf7pIcGkVx38zJafq', NULL, NULL, NULL, NULL, NULL, NULL, 'db242a2d0257676fe999db34bcd7543a:af22945ef53e11771b773c935335e42d3d43ad31fdfa060426cad795f6e7ddd2660407648131bf9808c867dd7d519a403bdd44c3150c0e838666fdfae99fda85', '2026-11-10 23:38:05.912', '2026-11-10 23:38:05.912');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('vEqRwXdH614PPSqKKhNG7dXjhQxbFO4i', 'NOTCj9qPT6Kod34ZduynXxAq2maYOs8l', 'credential', 'NOTCj9qPT6Kod34ZduynXxAq2maYOs8l', NULL, NULL, NULL, NULL, NULL, NULL, '8d002929a2c3296cd236d8e92b80af9a:3adfb84ffbdee058a9316bdc86c3bcb85273453fdd1a7be2e885f3426312104bc0195b47df7a8ff94c1d83c61a8316030c92f0b7c363ebf4a1a0959972bb87a1', '2026-11-10 23:38:06.195', '2026-11-10 23:38:06.195');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('BbShgrcy4RtDtqFovgpQ3N7ot9uGWggL', 'BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5', 'credential', 'BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5', NULL, NULL, NULL, NULL, NULL, NULL, '0a95d19b0dc1be5f84605b19ac4104a1:4a9b2016ddbf55a74417ce44e5c7196139e884d3d7ccb5140afdc968d53a0e31b2dcf78033b217de6970ce5926305aa721516e7936796498fd0f7e42808627a0', '2026-11-10 23:38:06.487', '2026-11-10 23:38:06.487');
INSERT INTO public.ekklesia_core_account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password, created_at, updated_at) VALUES ('yMJzyJnxExt6IWTE9BAFGfKqPFUmS9Di', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP', 'credential', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP', NULL, NULL, NULL, NULL, NULL, NULL, '2cdb6cff0f1aff298ff5785de8d297ee:324f09339357226a5b125fbaf5f64383eeb43db7a941a4c5135d0fb5de04e3f1282929b65b06d2e5195fdd58a513d3413922bbd85f3049c80ba5de494b154dab', '2026-11-10 23:38:17.782', '2026-11-10 23:38:17.782');


--
-- Data for Name: ekklesia_core_authorization_audit; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('bcefeb0c-22af-4f92-81fc-f9bc0275166a', 'platform_owner.grant', 'system', 'authorization-bootstrap-cli', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, '2026-11-10 23:37:51.911025+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('fe7d2875-c631-4a28-9ef6-b6ae52f50973', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.view', NULL, 'a54cdc82-04ec-42fc-9edc-c6962d0a7cdb', '2026-11-10 23:38:18.023179+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('d2dd6799-8315-4802-bb7a-3d1d1844eec5', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.timelines.manage', NULL, '6d59a06f-ea1a-470c-8e75-5dc8d0e54aba', '2026-11-10 23:38:18.034994+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('3ce6238d-90ec-458b-86e4-0eff82e76472', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.playback.control', NULL, '2ac6ea0e-5977-474b-8771-20e62a5a8fbc', '2026-11-10 23:38:18.044396+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('53ff0c78-cdd0-4058-be44-ed2fd17ba0cd', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.displays.manage', NULL, '7d71c95f-e779-4d1b-ae55-cf237a7de0ea', '2026-11-10 23:38:18.053673+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('ccae2564-5fa5-48d6-87ad-cc02f7820101', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.assets.manage', NULL, '41975578-509b-479a-a82d-ba9db77ba3a4', '2026-11-10 23:38:18.062625+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('641a300e-6c30-4b5e-9622-16c83ac1f4d2', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'ndALs6GYOmh8XVBHf7pIcGkVx38zJafq', 'core.devices.manage', NULL, '75930094-ddea-4109-8091-d423d6e57e94', '2026-11-10 23:38:18.071318+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('2a6583f8-db68-4e67-a51e-4cc911b7621c', 'grant.create', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP', 'signage.view', NULL, 'b923f607-18e4-47c2-8041-c90368837eb8', '2026-11-10 23:38:18.079493+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('9edb92a8-84d2-4276-8427-52d33aac9131', 'grant.revoke', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP', 'signage.view', NULL, 'b923f607-18e4-47c2-8041-c90368837eb8', '2026-11-10 23:38:18.087697+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('932b9263-fa1d-4e3c-93c6-b2664dfc697d', 'platform_owner.grant', 'system', NULL, '8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', NULL, NULL, NULL, '2026-11-10 23:38:19.536041+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('ead6eac4-46ef-4b94-abf9-0daa24b79bea', 'platform_owner.revoke', 'system', NULL, '8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', NULL, NULL, NULL, '2026-11-10 23:38:19.545524+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('14b59609-c318-40a1-9101-21c4553fc490', 'grant.create', 'system', NULL, 'NOTCj9qPT6Kod34ZduynXxAq2maYOs8l', 'signage.view', NULL, '30154fd2-4e19-46b3-9b3a-e5b70fd8ecf0', '2026-11-10 23:38:19.550295+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('8c663d65-bbce-4ebd-9960-7e4bb6fff414', 'grant.create', 'system', NULL, 'yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', 'signage.view', 'channel-group:main-hall', '5292bfbf-ea5d-4b94-b466-ee9b3bdf66fc', '2026-11-10 23:38:19.556213+00');
INSERT INTO public.ekklesia_core_authorization_audit (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at) VALUES ('49ff49ed-6fbe-47e9-8ea1-431e979679b5', 'grant.create', 'system', NULL, 'BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5', 'signage.view', NULL, 'de1b6a0f-20f8-409f-accb-0e83719b00e8', '2026-11-10 23:38:19.561138+00');


--
-- Data for Name: ekklesia_core_dashboard_group; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_dashboard_group (id, label, sort_order, created_at, updated_at, icon) VALUES ('group-0e7ab3c7-b4e5-4669-aa9d-4c16f2909d59', 'Worship', 0, '2026-11-10 23:38:18.108132+00', '2026-11-10 23:38:18.108132+00', NULL);


--
-- Data for Name: ekklesia_core_dashboard_placement; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_dashboard_placement (module_id, group_id, sort_order, created_at, updated_at) VALUES ('signage', 'group-0e7ab3c7-b4e5-4669-aa9d-4c16f2909d59', 0, '2026-11-10 23:38:18.118299+00', '2026-11-10 23:38:18.118299+00');


--
-- Data for Name: ekklesia_core_device; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_device (id, name, credential_hash, created_at, created_by_user_id, last_seen_at, revoked_at, revoked_by_user_id) VALUES ('4a901738-323d-4f0e-83e5-3fbd37223a33', 'Foyer screen', 'ac994497c010b1a2e22d3f3c1a793651a411b51f1c91bb1a5935b18d968703f2', '2026-11-10 23:38:18.208071+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:38:18.215+00', NULL, NULL);
INSERT INTO public.ekklesia_core_device (id, name, credential_hash, created_at, created_by_user_id, last_seen_at, revoked_at, revoked_by_user_id) VALUES ('50107d41-da4b-4311-a363-654f9229c0ea', 'Old lobby screen', 'a657a7143bf0fba34699de5ba7d15b37ac0838b3d7457b6a118cabd3ca26ed3f', '2026-11-10 23:38:18.279824+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:38:18.287+00', '2026-11-10 23:38:18.298+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR');


--
-- Data for Name: ekklesia_core_device_pairing_request; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_device_pairing_request (id, code, claim_secret_hash, module_id, permission_id, state, created_at, expires_at, device_name, approved_at, approved_by_user_id, consumed_at, device_id) VALUES ('0ff9474d-2077-4677-9bad-bef69348102a', '443536', '63ed9a5c6ef8739f72c234abeb66f33e5bf1cf24cd840a8638e1dd4ebab6c2c8', 'signage', 'signage.display.view', 'consumed', '2026-11-10 23:38:18.187757+00', '2026-11-10 23:48:18.185+00', 'Foyer screen', '2026-11-10 23:38:18.201+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:38:18.207+00', '4a901738-323d-4f0e-83e5-3fbd37223a33');
INSERT INTO public.ekklesia_core_device_pairing_request (id, code, claim_secret_hash, module_id, permission_id, state, created_at, expires_at, device_name, approved_at, approved_by_user_id, consumed_at, device_id) VALUES ('431bd39c-57a6-490e-ad0c-6b38f8bdcc1e', '869561', '1e1b9410f2992681b96860acdc32f571d92236bdb07ea56d22eaace6d5bfae57', 'signage', 'signage.display.view', 'consumed', '2026-11-10 23:38:18.25973+00', '2026-11-10 23:48:18.258+00', 'Old lobby screen', '2026-11-10 23:38:18.272+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:38:18.279+00', '50107d41-da4b-4311-a363-654f9229c0ea');


--
-- Data for Name: ekklesia_core_device_permission; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_device_permission (id, device_id, permission_id, granted_at, granted_by_user_id, revoked_at) VALUES ('4e98aeb0-7da6-4931-8e57-9dac80523bf9', '4a901738-323d-4f0e-83e5-3fbd37223a33', 'signage.display.view', '2026-11-10 23:38:18.208071+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL);
INSERT INTO public.ekklesia_core_device_permission (id, device_id, permission_id, granted_at, granted_by_user_id, revoked_at) VALUES ('65e0082c-d06e-4a21-a8b3-135054c59c54', '50107d41-da4b-4311-a363-654f9229c0ea', 'signage.display.view', '2026-11-10 23:38:18.279824+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:38:18.298+00');


--
-- Data for Name: ekklesia_core_grant; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('a54cdc82-04ec-42fc-9edc-c6962d0a7cdb', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.view', NULL, 'explicit', NULL, '2026-11-10 23:38:18.023179+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('6d59a06f-ea1a-470c-8e75-5dc8d0e54aba', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.timelines.manage', NULL, 'explicit', NULL, '2026-11-10 23:38:18.034994+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('2ac6ea0e-5977-474b-8771-20e62a5a8fbc', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.playback.control', NULL, 'explicit', NULL, '2026-11-10 23:38:18.044396+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('7d71c95f-e779-4d1b-ae55-cf237a7de0ea', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.displays.manage', NULL, 'explicit', NULL, '2026-11-10 23:38:18.053673+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('41975578-509b-479a-a82d-ba9db77ba3a4', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'signage.assets.manage', NULL, 'explicit', NULL, '2026-11-10 23:38:18.062625+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2099-01-01 00:00:00+00', NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('75930094-ddea-4109-8091-d423d6e57e94', 'ndALs6GYOmh8XVBHf7pIcGkVx38zJafq', 'core.devices.manage', NULL, 'explicit', NULL, '2026-11-10 23:38:18.071318+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('b923f607-18e4-47c2-8041-c90368837eb8', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP', 'signage.view', NULL, 'explicit', NULL, '2026-11-10 23:38:18.079493+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', NULL, '2026-11-10 23:38:18.087697+00', 'user', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR');
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('30154fd2-4e19-46b3-9b3a-e5b70fd8ecf0', 'NOTCj9qPT6Kod34ZduynXxAq2maYOs8l', 'signage.view', NULL, 'relationship', 'signage:viewer-team', '2026-11-10 23:38:19.550295+00', 'system', NULL, NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('5292bfbf-ea5d-4b94-b466-ee9b3bdf66fc', 'yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', 'signage.view', 'channel-group:main-hall', 'explicit', NULL, '2026-11-10 23:38:19.556213+00', 'system', NULL, NULL, NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_grant (id, user_id, permission_id, scope, source_kind, source_ref, created_at, created_by_actor_type, created_by_actor_id, expires_at, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('de1b6a0f-20f8-409f-accb-0e83719b00e8', 'BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5', 'signage.view', NULL, 'explicit', NULL, '2026-11-10 23:38:19.561138+00', 'system', NULL, '2026-11-10 23:38:21.561+00', NULL, NULL, NULL);


--
-- Data for Name: ekklesia_core_migrations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (1, 'core:0000_identity_core_tables', 'core', '0000_identity_core_tables', 0, 'f8f2086ef06f7a6943e8ffc4350bb010b37aed04c0a72030d2b153c986b1325f', '2026-11-10 23:37:50.7404+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (2, 'core:0001_authorization_core_tables', 'core', '0001_authorization_core_tables', 1, '830e1fbc26d05af08df8d8710c3d10e1f3016d32c41b8363cb661c49afcbe81e', '2026-11-10 23:37:50.747817+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (3, 'core:0002_authorization_integrity', 'core', '0002_authorization_integrity', 2, '63429473118065dfe3877a1baec61b8f61663b88127d9cb17707c859f27f6036', '2026-11-10 23:37:50.75032+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (4, 'core:0003_dashboard_navigation_tables', 'core', '0003_dashboard_navigation_tables', 3, '2cde27807aa4c199f26110eb478d6ada982dc427ade113b83804489e9d362bd0', '2026-11-10 23:37:50.754794+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (5, 'core:0004_module_lifecycle_state', 'core', '0004_module_lifecycle_state', 4, 'c8b5d8b3d48b707d5ebf72080fb2ed3dd8ce29810016e28ab81bb4c8edf0bd6f', '2026-11-10 23:37:50.756331+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (6, 'core:0005_module_configuration', 'core', '0005_module_configuration', 5, 'c8d57f24f84bd9a7dd52dfc49977d5837584a13e91666af79699a925e4dd4600', '2026-11-10 23:37:50.758514+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (7, 'core:0006_device_identity', 'core', '0006_device_identity', 6, '1db97b7e3ac56d80e8ffdb8a298f18cd992ea36691bec03ac477db77d55a294c', '2026-11-10 23:37:50.767651+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (8, 'core:0007_verified_bootstrap_owners', 'core', '0007_verified_bootstrap_owners', 7, '49013062f3e06a6c09aa8f11c8fd814e13d435406feb19e8ad9b730997bfe853', '2026-11-10 23:37:50.768243+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (9, 'core:0008_user_preferences', 'core', '0008_user_preferences', 8, 'fa9d4b0bb9d393b7f0a0ea3245159f065d280be900ca9f5254a596cdc755bab6', '2026-11-10 23:37:50.770278+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (10, 'core:0009_platform_display_pairing', 'core', '0009_platform_display_pairing', 9, '818eec0dd891084cc1815c098f10843cfe59ef60955d8a01ad96221a61ea2c2f', '2026-11-10 23:37:50.771014+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (11, 'core:0010_dashboard_group_icon', 'core', '0010_dashboard_group_icon', 10, '0ce56920eed6dc9837e58a760cbcaccfe00b25b695f454e86b379907612fa523', '2026-11-10 23:37:50.771594+00');
INSERT INTO public.ekklesia_core_migrations (applied_order, identity, module_id, migration_tag, migration_index, checksum, applied_at) OVERRIDING SYSTEM VALUE VALUES (12, 'signage:0000_initial', 'signage', '0000_initial', 0, 'fbbc448f9a951818bf37e89849ccdbfb55f3221260db0f59d1a2b245cc126838', '2026-11-10 23:37:50.800611+00');


--
-- Data for Name: ekklesia_core_module_configuration; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_module_configuration (module_id, key, value, created_at, updated_at) VALUES ('signage', 'timezone', 'Europe/London', '2026-11-10 23:38:18.097756+00', '2026-11-10 23:38:18.097756+00');
INSERT INTO public.ekklesia_core_module_configuration (module_id, key, value, created_at, updated_at) VALUES ('signage', 'crossfadeMilliseconds', '750', '2026-11-10 23:38:18.097756+00', '2026-11-10 23:38:18.097756+00');


--
-- Data for Name: ekklesia_core_module_state; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_module_state (module_id, enabled, created_at, updated_at) VALUES ('signage', true, '2026-11-10 23:38:18.132446+00', '2026-11-10 23:38:18.132446+00');


--
-- Data for Name: ekklesia_core_platform_owner; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_platform_owner (user_id, granted_at, granted_by_actor_type, granted_by_actor_id, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', '2026-11-10 23:37:51.911025+00', 'system', 'authorization-bootstrap-cli', NULL, NULL, NULL);
INSERT INTO public.ekklesia_core_platform_owner (user_id, granted_at, granted_by_actor_type, granted_by_actor_id, revoked_at, revoked_by_actor_type, revoked_by_actor_id) VALUES ('8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', '2026-11-10 23:38:19.536041+00', 'system', NULL, '2026-11-10 23:38:19.545524+00', 'system', NULL);


--
-- Data for Name: ekklesia_core_platform_owner_bootstrap; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_platform_owner_bootstrap (id, consumed_at, consumed_for_user_id) VALUES ('singleton', '2026-11-10 23:37:51.911025+00', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR');


--
-- Data for Name: ekklesia_core_session; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('nfgct9YihPUULVLRd1VfRXMroVjP7P1j', '2026-11-17 23:37:53.97', 'rqlAfQDhlSlXAKuDbXxQvSUOfpIoIm5f', '2026-11-10 23:37:53.97', '2026-11-10 23:37:53.97', '192.168.128.6', 'node', 'XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('pZ3UP7HHrwkzcjn5tKZaEsTcIXwWcDR6', '2026-11-17 23:37:54.276', '6tQjVHtfpBHxXYI31dQwxbfRvCCsTeKW', '2026-11-10 23:37:54.276', '2026-11-10 23:37:54.276', '192.168.128.6', 'node', '8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('UrUbdzRCXGIkKG3DmVqVXlYJFKCbEKv3', '2026-11-17 23:37:54.556', 'czVcUYvvVOJ7f3aThPDPm29eIykYP9XH', '2026-11-10 23:37:54.556', '2026-11-10 23:37:54.556', '192.168.128.6', 'node', 'yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('3MfXnqe8Ronet4Nn1NEyvlp5fbp4STEa', '2026-11-17 23:38:05.84', 't6DxSJMTMzDa9A50TkQFSNtiAhy5DxTj', '2026-11-10 23:38:05.84', '2026-11-10 23:38:05.84', '192.168.128.6', 'node', 'mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('64g9zUTyzJXvJ4kccsJL2lOOiPapdTU8', '2026-11-17 23:38:06.126', '16NeXYqWIMIzwZ0hupuIYUMYB0p5iycl', '2026-11-10 23:38:06.126', '2026-11-10 23:38:06.126', '192.168.128.6', 'node', 'ndALs6GYOmh8XVBHf7pIcGkVx38zJafq');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('h0CUFyFuf80qSEdLaHZewdYhwqMgd8Iy', '2026-11-17 23:38:06.406', '1eaug7rre9gz2emNV1LuE0s6sPVHI4Fy', '2026-11-10 23:38:06.406', '2026-11-10 23:38:06.406', '192.168.128.6', 'node', 'NOTCj9qPT6Kod34ZduynXxAq2maYOs8l');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('tg3M7exYOZF2aF822m7JEA2h0M8PQ1lR', '2026-11-17 23:38:17.711', 'byodnLluGHTVuYa5t86nbhvwK3xAc3mt', '2026-11-10 23:38:17.711', '2026-11-10 23:38:17.711', '192.168.128.6', 'node', 'BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5');
INSERT INTO public.ekklesia_core_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id) VALUES ('vVjFWbFE7Dl44oG7JZsXafuNLcDNBdze', '2026-11-17 23:38:17.996', 'MZX7J2wPETmJft6cLHhO8bXSpT75ApOQ', '2026-11-10 23:38:17.996', '2026-11-10 23:38:17.996', '192.168.128.6', 'node', 'xrGDB1e96QkLIbqpHv1FtcH2nluECizP');


--
-- Data for Name: ekklesia_core_user; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('XXzn9C5KRsQctT2p2V4rSyLMFxJhc5HR', 'owner@upgrade-fixture.test', 'owner@upgrade-fixture.test', true, NULL, '2026-11-10 23:37:51.892', '2026-11-10 23:37:51.903');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('8n3nVmwa7lWBBATDa8EftHiSB4aVmA3T', 'Former Owner', 'former-owner@upgrade-fixture.test', true, NULL, '2026-11-10 23:37:54.044', '2026-11-10 23:37:54.219');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', 'Plain Member', 'member@upgrade-fixture.test', true, NULL, '2026-11-10 23:37:54.337', '2026-11-10 23:37:54.498');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('mQnrlYF9rf9ipyIvf597pyxsPdZWY7vV', 'Signage Editor', 'signage-editor@upgrade-fixture.test', true, NULL, '2026-11-10 23:37:54.616', '2026-11-10 23:37:54.773');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('ndALs6GYOmh8XVBHf7pIcGkVx38zJafq', 'Device Manager', 'device-manager@upgrade-fixture.test', true, NULL, '2026-11-10 23:38:05.902', '2026-11-10 23:38:06.068');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('NOTCj9qPT6Kod34ZduynXxAq2maYOs8l', 'Relationship Viewer', 'relationship@upgrade-fixture.test', true, NULL, '2026-11-10 23:38:06.185', '2026-11-10 23:38:06.349');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('BU2NS98IB8t4DxPffdwVjZpiLZ11hZV5', 'Expired Grant', 'expired-grant@upgrade-fixture.test', true, NULL, '2026-11-10 23:38:06.464', '2026-11-10 23:38:06.641');
INSERT INTO public.ekklesia_core_user (id, name, email, email_verified, image, created_at, updated_at) VALUES ('xrGDB1e96QkLIbqpHv1FtcH2nluECizP', 'Revoked Grant', 'revoked-grant@upgrade-fixture.test', true, NULL, '2026-11-10 23:38:17.773', '2026-11-10 23:38:17.937');


--
-- Data for Name: ekklesia_core_user_preference; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.ekklesia_core_user_preference (user_id, appearance, motion, created_at, updated_at) VALUES ('yr2i36H6qBBBG9ApFMtuSmT7ymb8jyrm', 'dark', NULL, '2026-11-10 23:38:18.124935+00', '2026-11-10 23:38:18.124935+00');


--
-- Data for Name: ekklesia_core_verification; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_channel_groups; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.signage_channel_groups (id, name, revision, created_at, updated_at) VALUES ('b0dbe510-dabc-45af-802e-271fd3db2dce', 'Main', 1, '2026-11-10 23:37:53.070592+00', '2026-11-10 23:37:53.070592+00');
INSERT INTO public.signage_channel_groups (id, name, revision, created_at, updated_at) VALUES ('cca17577-efdc-42c2-8451-92a8fbaa6b2b', 'Main hall', 1, '2026-11-10 23:38:18.151357+00', '2026-11-10 23:38:18.151357+00');


--
-- Data for Name: signage_channels; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.signage_channels (id, group_id, key, name, is_default, created_at, updated_at) VALUES ('1f7473a6-708d-44d2-9fcd-fd64a7802abb', 'b0dbe510-dabc-45af-802e-271fd3db2dce', 'default', 'Default', true, '2026-11-10 23:37:53.070592+00', '2026-11-10 23:37:53.070592+00');
INSERT INTO public.signage_channels (id, group_id, key, name, is_default, created_at, updated_at) VALUES ('4c8c1073-0709-4629-a532-7ca5e0d51769', 'cca17577-efdc-42c2-8451-92a8fbaa6b2b', 'default', 'Default', true, '2026-11-10 23:38:18.151357+00', '2026-11-10 23:38:18.151357+00');


--
-- Data for Name: signage_image_assets; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_image_renditions; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_playback_states; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.signage_playback_states (group_id, active_timeline_id, pending_timeline_id, pending_requested_at, current_selection_id, current_slot_id, slot_started_at, slot_deadline_at, paused_remaining_ms, paused, blackout, static_asset_id, scheduled_timeline_id, scheduled_activation_at, revision, next_sequence, updated_at) VALUES ('b0dbe510-dabc-45af-802e-271fd3db2dce', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, false, NULL, NULL, NULL, 1, 1, '2026-11-10 23:37:53.070592+00');
INSERT INTO public.signage_playback_states (group_id, active_timeline_id, pending_timeline_id, pending_requested_at, current_selection_id, current_slot_id, slot_started_at, slot_deadline_at, paused_remaining_ms, paused, blackout, static_asset_id, scheduled_timeline_id, scheduled_activation_at, revision, next_sequence, updated_at) VALUES ('cca17577-efdc-42c2-8451-92a8fbaa6b2b', '87cb21aa-fa90-4396-877f-693b73b31901', NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, false, NULL, NULL, NULL, 3, 1, '2026-11-10 23:38:18.172+00');


--
-- Data for Name: signage_provider_sources; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_selection_variants; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_selections; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_timeline_slots; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: signage_timelines; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.signage_timelines (id, name, description, eligible_from, eligible_until, revision, created_at, updated_at) VALUES ('87cb21aa-fa90-4396-877f-693b73b31901', 'Upgrade fixture timeline', 'Created by the 0.2.8 upgrade fixture generator.', NULL, NULL, 1, '2026-11-10 23:38:18.14083+00', '2026-11-10 23:38:18.14083+00');


--
-- Data for Name: signage_viewers; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.signage_viewers (id, viewer_key, name, device_id, channel_id, last_seen_at, reported_timeline_id, reported_selection_id, reported_provider_id, reported_contribution_id, reported_playback_revision, offline_ready, cached_asset_count, last_error_code, last_error_detail, last_error_at, created_at, updated_at) VALUES ('4f54f3e1-60f1-41d7-8f32-a45d016beba0', 'upgrade-fixture-foyer', 'New display', '4a901738-323d-4f0e-83e5-3fbd37223a33', '1f7473a6-708d-44d2-9fcd-fd64a7802abb', '2026-11-10 23:38:18.228+00', NULL, NULL, NULL, NULL, NULL, false, 0, NULL, NULL, NULL, '2026-11-10 23:38:18.23801+00', '2026-11-10 23:38:18.241+00');


--
-- Name: ekklesia_core_migrations_applied_order_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.ekklesia_core_migrations_applied_order_seq', 12, true);


--
-- Name: ekklesia_core_account ekklesia_core_account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_account
    ADD CONSTRAINT ekklesia_core_account_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_authorization_audit ekklesia_core_authorization_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_authorization_audit
    ADD CONSTRAINT ekklesia_core_authorization_audit_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_dashboard_group ekklesia_core_dashboard_group_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_dashboard_group
    ADD CONSTRAINT ekklesia_core_dashboard_group_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_dashboard_placement ekklesia_core_dashboard_placement_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_dashboard_placement
    ADD CONSTRAINT ekklesia_core_dashboard_placement_pkey PRIMARY KEY (module_id);


--
-- Name: ekklesia_core_device_pairing_request ekklesia_core_device_pairing_request_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_pairing_request
    ADD CONSTRAINT ekklesia_core_device_pairing_request_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_device_permission ekklesia_core_device_permission_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_permission
    ADD CONSTRAINT ekklesia_core_device_permission_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_device ekklesia_core_device_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device
    ADD CONSTRAINT ekklesia_core_device_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_grant ekklesia_core_grant_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_grant
    ADD CONSTRAINT ekklesia_core_grant_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_migrations ekklesia_core_migrations_identity_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_migrations
    ADD CONSTRAINT ekklesia_core_migrations_identity_key UNIQUE (identity);


--
-- Name: ekklesia_core_migrations ekklesia_core_migrations_module_id_migration_index_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_migrations
    ADD CONSTRAINT ekklesia_core_migrations_module_id_migration_index_key UNIQUE (module_id, migration_index);


--
-- Name: ekklesia_core_migrations ekklesia_core_migrations_module_id_migration_tag_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_migrations
    ADD CONSTRAINT ekklesia_core_migrations_module_id_migration_tag_key UNIQUE (module_id, migration_tag);


--
-- Name: ekklesia_core_migrations ekklesia_core_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_migrations
    ADD CONSTRAINT ekklesia_core_migrations_pkey PRIMARY KEY (applied_order);


--
-- Name: ekklesia_core_module_configuration ekklesia_core_module_configuration_module_id_key_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_module_configuration
    ADD CONSTRAINT ekklesia_core_module_configuration_module_id_key_pk PRIMARY KEY (module_id, key);


--
-- Name: ekklesia_core_module_state ekklesia_core_module_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_module_state
    ADD CONSTRAINT ekklesia_core_module_state_pkey PRIMARY KEY (module_id);


--
-- Name: ekklesia_core_platform_owner_bootstrap ekklesia_core_platform_owner_bootstrap_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_platform_owner_bootstrap
    ADD CONSTRAINT ekklesia_core_platform_owner_bootstrap_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_platform_owner ekklesia_core_platform_owner_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_platform_owner
    ADD CONSTRAINT ekklesia_core_platform_owner_pkey PRIMARY KEY (user_id);


--
-- Name: ekklesia_core_session ekklesia_core_session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_session
    ADD CONSTRAINT ekklesia_core_session_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_session ekklesia_core_session_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_session
    ADD CONSTRAINT ekklesia_core_session_token_unique UNIQUE (token);


--
-- Name: ekklesia_core_user ekklesia_core_user_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_user
    ADD CONSTRAINT ekklesia_core_user_email_unique UNIQUE (email);


--
-- Name: ekklesia_core_user ekklesia_core_user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_user
    ADD CONSTRAINT ekklesia_core_user_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_user_preference ekklesia_core_user_preference_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_user_preference
    ADD CONSTRAINT ekklesia_core_user_preference_pkey PRIMARY KEY (user_id);


--
-- Name: ekklesia_core_verification ekklesia_core_verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_verification
    ADD CONSTRAINT ekklesia_core_verification_pkey PRIMARY KEY (id);


--
-- Name: signage_channel_groups signage_channel_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_channel_groups
    ADD CONSTRAINT signage_channel_groups_pkey PRIMARY KEY (id);


--
-- Name: signage_channels signage_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_channels
    ADD CONSTRAINT signage_channels_pkey PRIMARY KEY (id);


--
-- Name: signage_image_assets signage_image_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_image_assets
    ADD CONSTRAINT signage_image_assets_pkey PRIMARY KEY (id);


--
-- Name: signage_image_renditions signage_image_renditions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_image_renditions
    ADD CONSTRAINT signage_image_renditions_pkey PRIMARY KEY (id);


--
-- Name: signage_playback_states signage_playback_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_pkey PRIMARY KEY (group_id);


--
-- Name: signage_provider_sources signage_provider_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_provider_sources
    ADD CONSTRAINT signage_provider_sources_pkey PRIMARY KEY (id);


--
-- Name: signage_selection_variants signage_selection_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_selection_variants
    ADD CONSTRAINT signage_selection_variants_pkey PRIMARY KEY (id);


--
-- Name: signage_selections signage_selections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_selections
    ADD CONSTRAINT signage_selections_pkey PRIMARY KEY (id);


--
-- Name: signage_timeline_slots signage_timeline_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_timeline_slots
    ADD CONSTRAINT signage_timeline_slots_pkey PRIMARY KEY (id);


--
-- Name: signage_timelines signage_timelines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_timelines
    ADD CONSTRAINT signage_timelines_pkey PRIMARY KEY (id);


--
-- Name: signage_viewers signage_viewers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_viewers
    ADD CONSTRAINT signage_viewers_pkey PRIMARY KEY (id);


--
-- Name: ekklesia_core_account_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_account_user_id_idx ON public.ekklesia_core_account USING btree (user_id);


--
-- Name: ekklesia_core_authorization_audit_subject_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_authorization_audit_subject_idx ON public.ekklesia_core_authorization_audit USING btree (subject_user_id);


--
-- Name: ekklesia_core_dashboard_group_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_dashboard_group_order_idx ON public.ekklesia_core_dashboard_group USING btree (sort_order, id);


--
-- Name: ekklesia_core_dashboard_placement_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_dashboard_placement_group_idx ON public.ekklesia_core_dashboard_placement USING btree (group_id, sort_order);


--
-- Name: ekklesia_core_device_credential_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ekklesia_core_device_credential_hash_idx ON public.ekklesia_core_device USING btree (credential_hash);


--
-- Name: ekklesia_core_device_pairing_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_device_pairing_claim_idx ON public.ekklesia_core_device_pairing_request USING btree (claim_secret_hash);


--
-- Name: ekklesia_core_device_pairing_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ekklesia_core_device_pairing_code_idx ON public.ekklesia_core_device_pairing_request USING btree (code) WHERE (state <> 'consumed'::text);


--
-- Name: ekklesia_core_device_permission_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_device_permission_lookup_idx ON public.ekklesia_core_device_permission USING btree (device_id, permission_id);


--
-- Name: ekklesia_core_device_revoked_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_device_revoked_idx ON public.ekklesia_core_device USING btree (revoked_at);


--
-- Name: ekklesia_core_grant_user_permission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_grant_user_permission_idx ON public.ekklesia_core_grant USING btree (user_id, permission_id);


--
-- Name: ekklesia_core_module_configuration_module_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_module_configuration_module_idx ON public.ekklesia_core_module_configuration USING btree (module_id);


--
-- Name: ekklesia_core_session_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_session_user_id_idx ON public.ekklesia_core_session USING btree (user_id);


--
-- Name: ekklesia_core_verification_identifier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ekklesia_core_verification_identifier_idx ON public.ekklesia_core_verification USING btree (identifier);


--
-- Name: signage_channel_groups_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_channel_groups_name_idx ON public.signage_channel_groups USING btree (name);


--
-- Name: signage_channels_group_default_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_channels_group_default_key ON public.signage_channels USING btree (group_id) WHERE is_default;


--
-- Name: signage_channels_group_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_channels_group_key_key ON public.signage_channels USING btree (group_id, key);


--
-- Name: signage_image_assets_content_sha256_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_image_assets_content_sha256_key ON public.signage_image_assets USING btree (content_sha256);


--
-- Name: signage_image_assets_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_image_assets_status_idx ON public.signage_image_assets USING btree (status);


--
-- Name: signage_image_renditions_asset_kind_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_image_renditions_asset_kind_key ON public.signage_image_renditions USING btree (asset_id, kind);


--
-- Name: signage_provider_sources_provider_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_provider_sources_provider_idx ON public.signage_provider_sources USING btree (provider_id);


--
-- Name: signage_provider_sources_selection_scope_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_provider_sources_selection_scope_key ON public.signage_provider_sources USING btree (selection_scope);


--
-- Name: signage_provider_sources_timeline_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_provider_sources_timeline_idx ON public.signage_provider_sources USING btree (timeline_id);


--
-- Name: signage_selection_variants_selection_audience_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_selection_variants_selection_audience_key ON public.signage_selection_variants USING btree (selection_id, audience_key);


--
-- Name: signage_selections_group_resolved_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_selections_group_resolved_idx ON public.signage_selections USING btree (group_id, resolved_at);


--
-- Name: signage_selections_group_sequence_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_selections_group_sequence_key ON public.signage_selections USING btree (group_id, sequence);


--
-- Name: signage_selections_provider_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_selections_provider_item_idx ON public.signage_selections USING btree (provider_id, item_id);


--
-- Name: signage_timeline_slots_position_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_timeline_slots_position_key ON public.signage_timeline_slots USING btree (timeline_id, "position");


--
-- Name: signage_timeline_slots_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_timeline_slots_source_idx ON public.signage_timeline_slots USING btree (source_id);


--
-- Name: signage_timelines_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_timelines_name_idx ON public.signage_timelines USING btree (name);


--
-- Name: signage_viewers_channel_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_viewers_channel_idx ON public.signage_viewers USING btree (channel_id);


--
-- Name: signage_viewers_last_seen_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX signage_viewers_last_seen_idx ON public.signage_viewers USING btree (last_seen_at);


--
-- Name: signage_viewers_viewer_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX signage_viewers_viewer_key_key ON public.signage_viewers USING btree (viewer_key);


--
-- Name: ekklesia_core_account ekklesia_core_account_user_id_ekklesia_core_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_account
    ADD CONSTRAINT ekklesia_core_account_user_id_ekklesia_core_user_id_fk FOREIGN KEY (user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE CASCADE;


--
-- Name: ekklesia_core_dashboard_placement ekklesia_core_dashboard_placement_group_id_ekklesia_core_dashbo; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_dashboard_placement
    ADD CONSTRAINT ekklesia_core_dashboard_placement_group_id_ekklesia_core_dashbo FOREIGN KEY (group_id) REFERENCES public.ekklesia_core_dashboard_group(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_device ekklesia_core_device_created_by_user_id_ekklesia_core_user_id_f; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device
    ADD CONSTRAINT ekklesia_core_device_created_by_user_id_ekklesia_core_user_id_f FOREIGN KEY (created_by_user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_device_pairing_request ekklesia_core_device_pairing_request_approved_by_user_id_ekkles; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_pairing_request
    ADD CONSTRAINT ekklesia_core_device_pairing_request_approved_by_user_id_ekkles FOREIGN KEY (approved_by_user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_device_pairing_request ekklesia_core_device_pairing_request_device_id_ekklesia_core_de; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_pairing_request
    ADD CONSTRAINT ekklesia_core_device_pairing_request_device_id_ekklesia_core_de FOREIGN KEY (device_id) REFERENCES public.ekklesia_core_device(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_device_permission ekklesia_core_device_permission_device_id_ekklesia_core_device_; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_permission
    ADD CONSTRAINT ekklesia_core_device_permission_device_id_ekklesia_core_device_ FOREIGN KEY (device_id) REFERENCES public.ekklesia_core_device(id) ON DELETE CASCADE;


--
-- Name: ekklesia_core_device_permission ekklesia_core_device_permission_granted_by_user_id_ekklesia_cor; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device_permission
    ADD CONSTRAINT ekklesia_core_device_permission_granted_by_user_id_ekklesia_cor FOREIGN KEY (granted_by_user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_device ekklesia_core_device_revoked_by_user_id_ekklesia_core_user_id_f; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_device
    ADD CONSTRAINT ekklesia_core_device_revoked_by_user_id_ekklesia_core_user_id_f FOREIGN KEY (revoked_by_user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE SET NULL;


--
-- Name: ekklesia_core_grant ekklesia_core_grant_user_id_ekklesia_core_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_grant
    ADD CONSTRAINT ekklesia_core_grant_user_id_ekklesia_core_user_id_fk FOREIGN KEY (user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE CASCADE;


--
-- Name: ekklesia_core_platform_owner ekklesia_core_platform_owner_user_id_ekklesia_core_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_platform_owner
    ADD CONSTRAINT ekklesia_core_platform_owner_user_id_ekklesia_core_user_id_fk FOREIGN KEY (user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE CASCADE;


--
-- Name: ekklesia_core_session ekklesia_core_session_user_id_ekklesia_core_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_session
    ADD CONSTRAINT ekklesia_core_session_user_id_ekklesia_core_user_id_fk FOREIGN KEY (user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE CASCADE;


--
-- Name: ekklesia_core_user_preference ekklesia_core_user_preference_user_id_ekklesia_core_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ekklesia_core_user_preference
    ADD CONSTRAINT ekklesia_core_user_preference_user_id_ekklesia_core_user_id_fk FOREIGN KEY (user_id) REFERENCES public.ekklesia_core_user(id) ON DELETE CASCADE;


--
-- Name: signage_channels signage_channels_group_id_signage_channel_groups_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_channels
    ADD CONSTRAINT signage_channels_group_id_signage_channel_groups_id_fk FOREIGN KEY (group_id) REFERENCES public.signage_channel_groups(id) ON DELETE CASCADE;


--
-- Name: signage_image_renditions signage_image_renditions_asset_id_signage_image_assets_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_image_renditions
    ADD CONSTRAINT signage_image_renditions_asset_id_signage_image_assets_id_fk FOREIGN KEY (asset_id) REFERENCES public.signage_image_assets(id) ON DELETE CASCADE;


--
-- Name: signage_playback_states signage_playback_states_active_timeline_id_signage_timelines_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_active_timeline_id_signage_timelines_id FOREIGN KEY (active_timeline_id) REFERENCES public.signage_timelines(id) ON DELETE SET NULL;


--
-- Name: signage_playback_states signage_playback_states_group_id_signage_channel_groups_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_group_id_signage_channel_groups_id_fk FOREIGN KEY (group_id) REFERENCES public.signage_channel_groups(id) ON DELETE CASCADE;


--
-- Name: signage_playback_states signage_playback_states_pending_timeline_id_signage_timelines_i; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_pending_timeline_id_signage_timelines_i FOREIGN KEY (pending_timeline_id) REFERENCES public.signage_timelines(id) ON DELETE SET NULL;


--
-- Name: signage_playback_states signage_playback_states_scheduled_timeline_id_signage_timelines; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_scheduled_timeline_id_signage_timelines FOREIGN KEY (scheduled_timeline_id) REFERENCES public.signage_timelines(id) ON DELETE SET NULL;


--
-- Name: signage_playback_states signage_playback_states_static_asset_id_signage_image_assets_id; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_playback_states
    ADD CONSTRAINT signage_playback_states_static_asset_id_signage_image_assets_id FOREIGN KEY (static_asset_id) REFERENCES public.signage_image_assets(id) ON DELETE SET NULL;


--
-- Name: signage_provider_sources signage_provider_sources_timeline_id_signage_timelines_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_provider_sources
    ADD CONSTRAINT signage_provider_sources_timeline_id_signage_timelines_id_fk FOREIGN KEY (timeline_id) REFERENCES public.signage_timelines(id) ON DELETE CASCADE;


--
-- Name: signage_selection_variants signage_selection_variants_selection_id_signage_selections_id_f; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_selection_variants
    ADD CONSTRAINT signage_selection_variants_selection_id_signage_selections_id_f FOREIGN KEY (selection_id) REFERENCES public.signage_selections(id) ON DELETE CASCADE;


--
-- Name: signage_selections signage_selections_group_id_signage_channel_groups_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_selections
    ADD CONSTRAINT signage_selections_group_id_signage_channel_groups_id_fk FOREIGN KEY (group_id) REFERENCES public.signage_channel_groups(id) ON DELETE CASCADE;


--
-- Name: signage_selections signage_selections_slot_id_signage_timeline_slots_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_selections
    ADD CONSTRAINT signage_selections_slot_id_signage_timeline_slots_id_fk FOREIGN KEY (slot_id) REFERENCES public.signage_timeline_slots(id) ON DELETE SET NULL;


--
-- Name: signage_timeline_slots signage_timeline_slots_source_id_signage_provider_sources_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_timeline_slots
    ADD CONSTRAINT signage_timeline_slots_source_id_signage_provider_sources_id_fk FOREIGN KEY (source_id) REFERENCES public.signage_provider_sources(id) ON DELETE CASCADE;


--
-- Name: signage_timeline_slots signage_timeline_slots_timeline_id_signage_timelines_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_timeline_slots
    ADD CONSTRAINT signage_timeline_slots_timeline_id_signage_timelines_id_fk FOREIGN KEY (timeline_id) REFERENCES public.signage_timelines(id) ON DELETE CASCADE;


--
-- Name: signage_viewers signage_viewers_channel_id_signage_channels_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signage_viewers
    ADD CONSTRAINT signage_viewers_channel_id_signage_channels_id_fk FOREIGN KEY (channel_id) REFERENCES public.signage_channels(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--

\unrestrict eS5xo351neV07Fld11SsSy8zsDBBa1QGdMZwbQDJD3FizULgWI27WkRZguf7nQT

