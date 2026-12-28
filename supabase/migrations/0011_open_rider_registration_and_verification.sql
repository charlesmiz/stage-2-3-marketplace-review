-- =============================================================================
-- Migration 0011 (Frozen Revision v3 + Freeze Patches 1–6):
-- Open Public Rider Registration, Verification Provenance, & Single Admin Audit Pathway
--
-- Target: Supabase PostgreSQL (ZOGBEM development project zrbmlrylzjnkckpsrczt)
-- Verified preflight baseline:
--   - Execution role: postgres (rolbypassrls = true)
--   - Legacy rider baseline: 1 approved legacy rider with valid approver reference;
--     no orphaned rider profiles or approver references
--   - Existing public.profiles.phone records may be non-E.164 (no E.164 CHECK added)
--   - No active service zones yet (only BATCH15C_TEST fixtures; untouched by this migration)
-- Additive-only: Does not modify migrations 0001–0010. Does not drop tables or
-- legacy invitations. Uses zero destructive drops.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. New Enums (Idempotent)
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE public.rider_registration_source AS ENUM (
    'public_self_registration',
    'admin_invitation'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.rider_contact_verification_channel AS ENUM (
    'none',
    'email',
    'phone',
    'google'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.rider_verification_status AS ENUM (
    'pending_review',
    'verified',
    'rejected'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.rider_history_actor_type AS ENUM (
    'rider',
    'admin',
    'system'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.rider_verification_event_type AS ENUM (
    'legacy_migrated',
    'application_submitted',
    'application_updated',
    'contact_verified',
    'identity_verified',
    'eligibility_verified',
    'verification_completed',
    'verification_rejected',
    'rider_approved',
    'application_rejected',
    'application_reopened',
    'rider_suspended',
    'rider_reinstated'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Alter public.riders (Open Registration + Verification Provenance + FK Fix)
-- -----------------------------------------------------------------------------

-- 2a. Remove mandatory invitation requirement while keeping legacy FK intact
ALTER TABLE public.riders
  ALTER COLUMN invitation_id DROP NOT NULL;

-- 2b. Replace exact 0002 FK (ON DELETE SET NULL) with ON DELETE RESTRICT
--     Verified in 0002_core_identities_and_sessions.sql:68 (riders_approved_by_admin_id_fkey).
ALTER TABLE public.riders
  DROP CONSTRAINT IF EXISTS riders_approved_by_admin_id_fkey;

ALTER TABLE public.riders
  DROP CONSTRAINT IF EXISTS fk_riders_approved_by_admin;

ALTER TABLE public.riders
  ADD CONSTRAINT fk_riders_approved_by_admin
  FOREIGN KEY (approved_by_admin_id)
  REFERENCES public.profiles(id)
  ON DELETE RESTRICT;

-- 2c. Add open registration and verification tracking columns
ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS registration_source public.rider_registration_source
    NOT NULL DEFAULT 'public_self_registration',
  ADD COLUMN IF NOT EXISTS contact_verification_channel public.rider_contact_verification_channel
    NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS contact_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verification_status public.rider_verification_status
    NOT NULL DEFAULT 'pending_review',
  ADD COLUMN IF NOT EXISTS identity_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS eligibility_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verified_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verification_notes TEXT
    CHECK (verification_notes IS NULL OR pg_catalog.char_length(verification_notes) <= 1000),
  ADD COLUMN IF NOT EXISTS application_submitted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  ADD COLUMN IF NOT EXISTS legacy_verification_review_required BOOLEAN NOT NULL DEFAULT FALSE;

-- -----------------------------------------------------------------------------
-- 3. Immutable Rider Verification & Review History Table (System Actor Model)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.rider_verification_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_profile_id UUID NOT NULL REFERENCES public.riders(profile_id) ON DELETE RESTRICT,
  event_type public.rider_verification_event_type NOT NULL,
  actor_type public.rider_history_actor_type NOT NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_role public.app_role,
  previous_verification_status public.rider_verification_status,
  new_verification_status public.rider_verification_status,
  previous_approval_status public.rider_approval_status,
  new_approval_status public.rider_approval_status,
  reason TEXT CHECK (reason IS NULL OR pg_catalog.char_length(reason) <= 500),
  notes TEXT CHECK (notes IS NULL OR pg_catalog.char_length(notes) <= 1000),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_rider_verification_history_actor_consistency CHECK (
    (
      actor_type = 'system'::public.rider_history_actor_type
      AND actor_user_id IS NULL
      AND actor_role IS NULL
    )
    OR (
      actor_type = 'rider'::public.rider_history_actor_type
      AND actor_user_id IS NOT NULL
      AND actor_role = 'rider'::public.app_role
    )
    OR (
      actor_type = 'admin'::public.rider_history_actor_type
      AND actor_user_id IS NOT NULL
      AND actor_role = 'admin'::public.app_role
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_rider_verification_history_rider_created
  ON public.rider_verification_history (rider_profile_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rider_verification_history_event_created
  ON public.rider_verification_history (event_type, created_at DESC);

-- Unconditional append-only immutability triggers (cannot be bypassed by BYPASSRLS or service_role)
DROP TRIGGER IF EXISTS trg_rider_verification_history_immutable ON public.rider_verification_history;
CREATE TRIGGER trg_rider_verification_history_immutable
  BEFORE UPDATE OR DELETE ON public.rider_verification_history
  FOR EACH ROW EXECUTE FUNCTION app_private.prevent_immutable_row_mutation();

CREATE OR REPLACE FUNCTION app_private.prevent_immutable_table_truncate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Table %.% is append-only and cannot be truncated.', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION app_private.prevent_immutable_table_truncate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rider_verification_history_no_truncate ON public.rider_verification_history;
CREATE TRIGGER trg_rider_verification_history_no_truncate
  BEFORE TRUNCATE ON public.rider_verification_history
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.prevent_immutable_table_truncate();

-- -----------------------------------------------------------------------------
-- 4. Backfill Existing Rider Rows (Before Adding New CHECK Constraints)
-- -----------------------------------------------------------------------------

-- 4a. Deterministic pre-pass across all pre-existing rider rows:
--     preserve original riders.created_at as application_submitted_at and
--     explicitly force is_online = FALSE for any non-approved rider.
UPDATE public.riders
SET
  application_submitted_at = created_at,
  is_online = CASE
    WHEN approval_status = 'approved'::public.rider_approval_status THEN is_online
    ELSE FALSE
  END;

-- 4b. Backfill legacy invitation-based riders and write system-attributed history
DO $$
DECLARE
  v_rec RECORD;
  v_channel public.rider_contact_verification_channel;
  v_email_at TIMESTAMPTZ;
  v_phone_at TIMESTAMPTZ;
  v_contact_at TIMESTAMPTZ;
  v_ver_status public.rider_verification_status;
  v_legacy_flag BOOLEAN;
  v_is_google BOOLEAN;
BEGIN
  FOR v_rec IN
    SELECT
      r.profile_id,
      r.invitation_id,
      r.approval_status,
      r.is_online,
      r.created_at,
      p.phone AS profile_phone,
      u.email,
      u.email_confirmed_at,
      u.phone_confirmed_at,
      u.phone AS auth_phone,
      u.raw_app_meta_data
    FROM public.riders r
    JOIN public.profiles p ON p.id = r.profile_id
    LEFT JOIN auth.users u ON u.id = r.profile_id
    WHERE r.invitation_id IS NOT NULL
  LOOP
    v_is_google := (
      COALESCE(v_rec.raw_app_meta_data ->> 'provider', '') = 'google'
      OR COALESCE(v_rec.raw_app_meta_data -> 'providers', '[]'::jsonb) ? 'google'
    );

    v_email_at := CASE
      WHEN v_rec.email_confirmed_at IS NOT NULL
       AND NULLIF(pg_catalog.btrim(v_rec.email), '') IS NOT NULL
      THEN v_rec.email_confirmed_at
      ELSE NULL
    END;

    v_phone_at := CASE
      WHEN v_rec.phone_confirmed_at IS NOT NULL
       AND NULLIF(pg_catalog.btrim(v_rec.auth_phone), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(v_rec.profile_phone), '') IS NOT NULL
       AND pg_catalog.ltrim(pg_catalog.btrim(v_rec.auth_phone), '+')
           = pg_catalog.ltrim(pg_catalog.btrim(v_rec.profile_phone), '+')
      THEN v_rec.phone_confirmed_at
      ELSE NULL
    END;

    IF v_phone_at IS NOT NULL THEN
      v_channel := 'phone'::public.rider_contact_verification_channel;
      v_contact_at := v_phone_at;
    ELSIF v_email_at IS NOT NULL AND v_is_google THEN
      v_channel := 'google'::public.rider_contact_verification_channel;
      v_contact_at := v_email_at;
    ELSIF v_email_at IS NOT NULL THEN
      v_channel := 'email'::public.rider_contact_verification_channel;
      v_contact_at := v_email_at;
    ELSE
      v_channel := 'none'::public.rider_contact_verification_channel;
      v_contact_at := NULL;
    END IF;

    IF v_rec.approval_status = 'rejected'::public.rider_approval_status THEN
      v_ver_status := 'rejected'::public.rider_verification_status;
      v_legacy_flag := FALSE;
    ELSIF v_rec.approval_status = 'approved'::public.rider_approval_status THEN
      v_ver_status := 'pending_review'::public.rider_verification_status;
      v_legacy_flag := TRUE;
    ELSE
      v_ver_status := 'pending_review'::public.rider_verification_status;
      v_legacy_flag := FALSE;
    END IF;

    UPDATE public.riders
    SET
      registration_source = 'admin_invitation'::public.rider_registration_source,
      contact_verification_channel = v_channel,
      email_verified_at = v_email_at,
      phone_verified_at = v_phone_at,
      contact_verified_at = v_contact_at,
      verification_status = v_ver_status,
      identity_verified_at = NULL,
      eligibility_verified_at = NULL,
      verified_by_admin_id = NULL,
      verified_at = NULL,
      application_submitted_at = v_rec.created_at,
      is_online = CASE
        WHEN v_rec.approval_status = 'approved'::public.rider_approval_status THEN v_rec.is_online
        ELSE FALSE
      END,
      legacy_verification_review_required = v_legacy_flag
    WHERE profile_id = v_rec.profile_id;

    -- Idempotent system-attributed migration provenance row
    IF NOT EXISTS (
      SELECT 1
      FROM public.rider_verification_history h
      WHERE h.rider_profile_id = v_rec.profile_id
        AND h.event_type = 'legacy_migrated'::public.rider_verification_event_type
    ) THEN
      INSERT INTO public.rider_verification_history (
        rider_profile_id,
        event_type,
        actor_type,
        actor_user_id,
        actor_role,
        previous_verification_status,
        new_verification_status,
        previous_approval_status,
        new_approval_status,
        notes,
        metadata
      ) VALUES (
        v_rec.profile_id,
        'legacy_migrated'::public.rider_verification_event_type,
        'system'::public.rider_history_actor_type,
        NULL,
        NULL,
        NULL,
        v_ver_status,
        v_rec.approval_status,
        v_rec.approval_status,
        'Legacy invitation-based rider migrated to open verification model.',
        pg_catalog.jsonb_build_object(
          'source', 'migration',
          'migration', '0011_open_rider_registration_and_verification',
          'had_invitation_id', (v_rec.invitation_id IS NOT NULL),
          'contact_channel_inferred', v_channel::text,
          'legacy_verification_review_required', v_legacy_flag
        )
      );
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Strict Integrity Constraints & Indexes on public.riders
-- -----------------------------------------------------------------------------

-- 5a. Channel-specific contact verification consistency
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_contact_verification_consistency CHECK (
      (
        contact_verification_channel = 'none'::public.rider_contact_verification_channel
        AND contact_verified_at IS NULL
      )
      OR (
        contact_verification_channel = 'email'::public.rider_contact_verification_channel
        AND contact_verified_at IS NOT NULL
        AND email_verified_at IS NOT NULL
      )
      OR (
        contact_verification_channel = 'phone'::public.rider_contact_verification_channel
        AND contact_verified_at IS NOT NULL
        AND phone_verified_at IS NOT NULL
      )
      OR (
        contact_verification_channel = 'google'::public.rider_contact_verification_channel
        AND contact_verified_at IS NOT NULL
        AND email_verified_at IS NOT NULL
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5b. Verification completion provenance consistency
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_verification_consistency CHECK (
      (
        verification_status = 'verified'::public.rider_verification_status
        AND contact_verification_channel <> 'none'::public.rider_contact_verification_channel
        AND contact_verified_at IS NOT NULL
        AND identity_verified_at IS NOT NULL
        AND eligibility_verified_at IS NOT NULL
        AND verified_by_admin_id IS NOT NULL
        AND verified_at IS NOT NULL
      )
      OR (
        verification_status <> 'verified'::public.rider_verification_status
        AND verified_by_admin_id IS NULL
        AND verified_at IS NULL
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5c. Verified riders cannot still require legacy verification review
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_verified_not_legacy_review CHECK (
      NOT (
        verification_status = 'verified'::public.rider_verification_status
        AND legacy_verification_review_required = TRUE
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5d. Approved riders can never remain approved with verification_status = rejected
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_approved_not_verification_rejected CHECK (
      NOT (
        approval_status = 'approved'::public.rider_approval_status
        AND verification_status = 'rejected'::public.rider_verification_status
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5e. Approved riders must be verified or explicitly flagged for legacy review
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_approved_requires_verification_or_legacy CHECK (
      approval_status <> 'approved'::public.rider_approval_status
      OR verification_status = 'verified'::public.rider_verification_status
      OR legacy_verification_review_required = TRUE
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5f. Admin invitation source must reference an invitation row
DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_rider_registration_source_invitation CHECK (
      registration_source <> 'admin_invitation'::public.rider_registration_source
      OR invitation_id IS NOT NULL
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_riders_review_queue
  ON public.riders (pilot_area_code, approval_status, verification_status, application_submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_riders_legacy_review
  ON public.riders (legacy_verification_review_required)
  WHERE legacy_verification_review_required = TRUE;

-- -----------------------------------------------------------------------------
-- 6. RLS Policies & Grants Hardening
-- -----------------------------------------------------------------------------

-- 6a. rider_verification_history: SELECT-only for active admins and service_role;
--     ZERO direct INSERT, UPDATE, DELETE, or TRUNCATE grants for any API role.
--     Inserts occur exclusively via trusted SECURITY DEFINER functions owned by
--     postgres (rolbypassrls = true).
ALTER TABLE public.rider_verification_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rider_verification_history FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rider_verification_history FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.rider_verification_history TO authenticated, service_role;

DROP POLICY IF EXISTS "rider_verification_history_admin_select" ON public.rider_verification_history;
DROP POLICY IF EXISTS "rider_verification_history_admin_insert" ON public.rider_verification_history;

CREATE POLICY "rider_verification_history_admin_select"
  ON public.rider_verification_history FOR SELECT
  TO authenticated
  USING (app_private.is_active_admin());

-- 6b. public.riders: remove direct authenticated admin UPDATE policy.
--     Admins retain SELECT via riders_select_own_or_admin; riders retain own
--     operational UPDATE via riders_update_own_operational (guarded by trigger).
DROP POLICY IF EXISTS "riders_admin_update" ON public.riders;

-- 6c. public.profiles: prevent direct authenticated admin updates on verified or
--     approved rider profiles; such mutations require an audited server operation.
DROP POLICY IF EXISTS "profiles_admin_update" ON public.profiles;
CREATE POLICY "profiles_admin_update"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    app_private.is_active_admin()
    AND NOT (
      role = 'rider'::public.app_role
      AND EXISTS (
        SELECT 1
        FROM public.riders r
        WHERE r.profile_id = public.profiles.id
          AND (
            r.identity_verified_at IS NOT NULL
            OR r.verification_status = 'verified'::public.rider_verification_status
            OR r.approval_status = 'approved'::public.rider_approval_status
          )
      )
    )
  )
  WITH CHECK (
    app_private.is_active_admin()
    AND NOT (
      role = 'rider'::public.app_role
      AND EXISTS (
        SELECT 1
        FROM public.riders r
        WHERE r.profile_id = public.profiles.id
          AND (
            r.identity_verified_at IS NOT NULL
            OR r.verification_status = 'verified'::public.rider_verification_status
            OR r.approval_status = 'approved'::public.rider_approval_status
          )
      )
    )
  );

-- -----------------------------------------------------------------------------
-- 7. Hardened Guard Triggers on public.riders and public.profiles
-- -----------------------------------------------------------------------------

-- 7a. app_private.guard_riders_update() — SECURITY INVOKER
--     - Exempts ONLY app_private.is_privileged_db_context() (NOT is_privileged_or_admin()).
--     - Locks ALL protected approval, verification, provenance, and motorcycle identity
--       columns (plate_number, bike_model, bike_color) against direct authenticated updates.
--     - Permits approved active riders to directly update ONLY is_online & last_seen_at.
CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  -- Universal invariant enforced even for privileged callers
  IF NEW.is_online = TRUE AND NEW.approval_status <> 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Only approved riders may be set online.'
      USING ERRCODE = '22023';
  END IF;

  -- Only privileged DB contexts (service_role or SECURITY DEFINER owner) may mutate
  -- protected approval, verification, or registered motorcycle fields.
  IF app_private.is_privileged_db_context() THEN
    RETURN NEW;
  END IF;

  IF NOT app_private.is_non_anonymous_authenticated()
     OR NEW.profile_id IS DISTINCT FROM auth.uid()
     OR OLD.profile_id IS DISTINCT FROM auth.uid()
     OR NOT EXISTS (
       SELECT 1
       FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.role = 'rider'::public.app_role
         AND p.account_status = 'active'::public.account_status
     ) THEN
    RAISE EXCEPTION 'Direct updates to rider records require an active non-anonymous rider session on your own record.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
     OR NEW.registration_source IS DISTINCT FROM OLD.registration_source
     OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.plate_number IS DISTINCT FROM OLD.plate_number
     OR NEW.bike_model IS DISTINCT FROM OLD.bike_model
     OR NEW.bike_color IS DISTINCT FROM OLD.bike_color
     OR NEW.contact_verification_channel IS DISTINCT FROM OLD.contact_verification_channel
     OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
     OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
     OR NEW.contact_verified_at IS DISTINCT FROM OLD.contact_verified_at
     OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
     OR NEW.identity_verified_at IS DISTINCT FROM OLD.identity_verified_at
     OR NEW.eligibility_verified_at IS DISTINCT FROM OLD.eligibility_verified_at
     OR NEW.verified_by_admin_id IS DISTINCT FROM OLD.verified_by_admin_id
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     OR NEW.verification_notes IS DISTINCT FROM OLD.verification_notes
     OR NEW.application_submitted_at IS DISTINCT FROM OLD.application_submitted_at
     OR NEW.legacy_verification_review_required IS DISTINCT FROM OLD.legacy_verification_review_required
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected rider approval, verification, administrative, or motorcycle identity fields cannot be modified directly.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.approval_status <> 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Operational availability cannot be changed until your rider account is approved.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_riders_update() FROM PUBLIC, anon, authenticated;

-- 7b. app_private.guard_profiles_update() — SECURITY INVOKER
--     - Exempts ONLY app_private.is_privileged_db_context() before enforcing the
--       verified/approved rider identity & contact lock (blocks both riders and
--       direct authenticated administrators outside an audited server operation).
--     - Preserves existing admin updates on non-rider / unverified profiles and
--       all 0008 self-update protections.
CREATE OR REPLACE FUNCTION app_private.guard_profiles_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_db_context() THEN
    RETURN NEW;
  END IF;

  IF OLD.role = 'rider'::public.app_role
     AND (
       NEW.full_name IS DISTINCT FROM OLD.full_name
       OR NEW.phone IS DISTINCT FROM OLD.phone
       OR NEW.role IS DISTINCT FROM OLD.role
     )
     AND EXISTS (
       SELECT 1
       FROM public.riders r
       WHERE r.profile_id = OLD.id
         AND (
           r.identity_verified_at IS NOT NULL
           OR r.verification_status = 'verified'::public.rider_verification_status
           OR r.approval_status = 'approved'::public.rider_approval_status
         )
     ) THEN
    RAISE EXCEPTION 'Verified or approved rider identity and contact fields cannot be modified directly; use an audited administrative operation.'
      USING ERRCODE = '42501';
  END IF;

  IF app_private.is_active_admin() THEN
    RETURN NEW;
  END IF;

  IF OLD.account_status <> 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive accounts cannot update profile details.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.account_status IS DISTINCT FROM OLD.account_status
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected profile identity or privilege fields cannot be modified directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_profiles_update() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 8. Dynamic Active Pilot-Area Resolver (Zero Hardcoded Pilot Code)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.resolve_active_pilot_area_code(
  p_requested_code TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_code TEXT := NULLIF(pg_catalog.btrim(p_requested_code), '');
  v_resolved_code TEXT;
  v_active_count INTEGER;
BEGIN
  IF v_clean_code IS NOT NULL THEN
    SELECT z.pilot_area_code
    INTO v_resolved_code
    FROM public.zones z
    WHERE z.is_active = TRUE
      AND z.pilot_area_code = v_clean_code
    LIMIT 1;

    IF v_resolved_code IS NULL THEN
      RAISE EXCEPTION 'Requested pilot area code is not active or not supported.'
        USING ERRCODE = '22023';
    END IF;

    RETURN v_resolved_code;
  END IF;

  SELECT
    pg_catalog.count(DISTINCT z.pilot_area_code),
    pg_catalog.min(z.pilot_area_code)
  INTO v_active_count, v_resolved_code
  FROM public.zones z
  WHERE z.is_active = TRUE;

  IF v_active_count = 1 AND v_resolved_code IS NOT NULL THEN
    RETURN v_resolved_code;
  ELSIF v_active_count = 0 THEN
    RAISE EXCEPTION 'No active pilot operating area is currently configured.'
      USING ERRCODE = '22023';
  ELSE
    RAISE EXCEPTION 'Multiple active pilot operating areas exist; an explicit pilot_area_code must be supplied.'
      USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_private.resolve_active_pilot_area_code(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.resolve_active_pilot_area_code(TEXT) TO service_role;

-- -----------------------------------------------------------------------------
-- 9. Rider Self-Registration & Contact Sync RPCs
-- -----------------------------------------------------------------------------

-- 9a. public.submit_rider_application(...) — SECURITY DEFINER
--     - Fails closed unless auth.users proves verified email, phone, or Google ownership.
--     - Provisions public.profiles via ON CONFLICT (id) DO NOTHING, then locks via
--       SELECT ... FOR UPDATE and verifies role = 'rider' and account_status = 'active'.
--     - Blocks resubmission once approved, rejected, suspended, or once ANY admin
--       verification check (identity, eligibility, or verified) has been recorded.
CREATE OR REPLACE FUNCTION public.submit_rider_application(
  p_full_name TEXT,
  p_phone TEXT,
  p_plate_number TEXT,
  p_bike_model TEXT,
  p_bike_color TEXT,
  p_pilot_area_code TEXT DEFAULT NULL
)
RETURNS TABLE (
  profile_id UUID,
  approval_status public.rider_approval_status,
  verification_status public.rider_verification_status,
  contact_verification_channel public.rider_contact_verification_channel,
  contact_verified_at TIMESTAMPTZ,
  pilot_area_code TEXT,
  registration_source public.rider_registration_source,
  application_submitted_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_auth RECORD;
  v_profile RECORD;
  v_existing_rider RECORD;
  v_clean_name TEXT := pg_catalog.btrim(COALESCE(p_full_name, ''));
  v_clean_phone TEXT := pg_catalog.btrim(COALESCE(p_phone, ''));
  v_clean_plate TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_plate_number, '')));
  v_clean_model TEXT := pg_catalog.btrim(COALESCE(p_bike_model, ''));
  v_clean_color TEXT := pg_catalog.btrim(COALESCE(p_bike_color, ''));
  v_pilot_area TEXT;
  v_is_google BOOLEAN := FALSE;
  v_email_at TIMESTAMPTZ;
  v_phone_at TIMESTAMPTZ;
  v_channel public.rider_contact_verification_channel;
  v_contact_at TIMESTAMPTZ;
  v_submitted_at TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'A verified non-anonymous authenticated session is required to apply as a rider.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.char_length(v_clean_name) < 2 OR pg_catalog.char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Full name must be between 2 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Phone number must be in valid E.164 format (e.g., +2348012345678).'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_clean_plate) < 4 OR pg_catalog.char_length(v_clean_plate) > 20 THEN
    RAISE EXCEPTION 'Motorcycle plate number must be between 4 and 20 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_clean_model) < 2 OR pg_catalog.char_length(v_clean_model) > 80 THEN
    RAISE EXCEPTION 'Motorcycle model must be between 2 and 80 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_clean_color) < 2 OR pg_catalog.char_length(v_clean_color) > 40 THEN
    RAISE EXCEPTION 'Motorcycle color must be between 2 and 40 characters.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zogbem:rider_application:' || v_uid::text, 0)
  );

  SELECT
    u.id,
    COALESCE(u.is_anonymous, FALSE) AS is_anonymous,
    u.deleted_at,
    u.banned_until,
    u.email,
    u.email_confirmed_at,
    u.phone_confirmed_at,
    u.phone AS auth_phone,
    u.raw_app_meta_data
  INTO v_auth
  FROM auth.users u
  WHERE u.id = v_uid;

  IF NOT FOUND OR v_auth.is_anonymous OR v_auth.deleted_at IS NOT NULL
     OR (v_auth.banned_until IS NOT NULL AND v_auth.banned_until > v_now) THEN
    RAISE EXCEPTION 'Account is not eligible to submit a rider application.'
      USING ERRCODE = '42501';
  END IF;

  v_is_google := (
    COALESCE(v_auth.raw_app_meta_data ->> 'provider', '') = 'google'
    OR COALESCE(v_auth.raw_app_meta_data -> 'providers', '[]'::jsonb) ? 'google'
  );

  v_email_at := CASE
    WHEN v_auth.email_confirmed_at IS NOT NULL
     AND NULLIF(pg_catalog.btrim(v_auth.email), '') IS NOT NULL
    THEN v_auth.email_confirmed_at
    ELSE NULL
  END;

  v_phone_at := CASE
    WHEN v_auth.phone_confirmed_at IS NOT NULL
     AND NULLIF(pg_catalog.btrim(v_auth.auth_phone), '') IS NOT NULL
     AND pg_catalog.ltrim(pg_catalog.btrim(v_auth.auth_phone), '+')
         = pg_catalog.ltrim(v_clean_phone, '+')
    THEN v_auth.phone_confirmed_at
    ELSE NULL
  END;

  IF v_phone_at IS NOT NULL THEN
    v_channel := 'phone'::public.rider_contact_verification_channel;
    v_contact_at := v_phone_at;
  ELSIF v_email_at IS NOT NULL AND v_is_google THEN
    v_channel := 'google'::public.rider_contact_verification_channel;
    v_contact_at := v_email_at;
  ELSIF v_email_at IS NOT NULL THEN
    v_channel := 'email'::public.rider_contact_verification_channel;
    v_contact_at := v_email_at;
  ELSE
    v_channel := 'none'::public.rider_contact_verification_channel;
    v_contact_at := NULL;
  END IF;

  IF v_channel = 'none'::public.rider_contact_verification_channel OR v_contact_at IS NULL THEN
    RAISE EXCEPTION 'Verified email, phone, or Google contact ownership is required before submitting a rider application.'
      USING ERRCODE = '42501';
  END IF;

  v_pilot_area := app_private.resolve_active_pilot_area_code(p_pilot_area_code);

  -- Provision profile idempotently without ever overwriting an existing profile
  INSERT INTO public.profiles (id, role, account_status, full_name, phone)
  VALUES (
    v_uid,
    'rider'::public.app_role,
    'active'::public.account_status,
    v_clean_name,
    v_clean_phone
  )
  ON CONFLICT (id) DO NOTHING;

  -- Lock authoritative profile row and verify role + account_status before touching riders
  SELECT p.id, p.role, p.account_status
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unable to resolve profile record for rider application.'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile.role <> 'rider'::public.app_role THEN
    RAISE EXCEPTION 'Existing non-rider accounts cannot apply as riders.'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile.account_status <> 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive rider profiles cannot submit or update applications.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_existing_rider
  FROM public.riders r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_rider.approval_status <> 'pending_approval'::public.rider_approval_status THEN
      RAISE EXCEPTION 'Cannot resubmit application when approval status is %.', v_existing_rider.approval_status
        USING ERRCODE = '42501';
    END IF;

    IF v_existing_rider.verification_status <> 'pending_review'::public.rider_verification_status
       OR v_existing_rider.identity_verified_at IS NOT NULL
       OR v_existing_rider.eligibility_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Application details cannot be modified after verification checks have begun.'
        USING ERRCODE = '42501';
    END IF;

    UPDATE public.profiles
    SET
      full_name = v_clean_name,
      phone = v_clean_phone
    WHERE id = v_uid;

    UPDATE public.riders
    SET
      pilot_area_code = v_pilot_area,
      plate_number = v_clean_plate,
      bike_model = v_clean_model,
      bike_color = v_clean_color,
      contact_verification_channel = v_channel,
      email_verified_at = v_email_at,
      phone_verified_at = v_phone_at,
      contact_verified_at = v_contact_at
    WHERE profile_id = v_uid
    RETURNING public.riders.application_submitted_at INTO v_submitted_at;

    INSERT INTO public.rider_verification_history (
      rider_profile_id,
      event_type,
      actor_type,
      actor_user_id,
      actor_role,
      previous_verification_status,
      new_verification_status,
      previous_approval_status,
      new_approval_status,
      metadata
    ) VALUES (
      v_uid,
      'application_updated'::public.rider_verification_event_type,
      'rider'::public.rider_history_actor_type,
      v_uid,
      'rider'::public.app_role,
      v_existing_rider.verification_status,
      v_existing_rider.verification_status,
      v_existing_rider.approval_status,
      v_existing_rider.approval_status,
      pg_catalog.jsonb_build_object(
        'contact_verification_channel', v_channel::text,
        'pilot_area_code', v_pilot_area
      )
    );
  ELSE
    -- Sync submitted name/phone onto the verified active rider profile before creating rider row
    UPDATE public.profiles
    SET
      full_name = v_clean_name,
      phone = v_clean_phone
    WHERE id = v_uid;

    INSERT INTO public.riders (
      profile_id,
      invitation_id,
      registration_source,
      approval_status,
      pilot_area_code,
      vehicle_type,
      plate_number,
      bike_model,
      bike_color,
      is_online,
      contact_verification_channel,
      email_verified_at,
      phone_verified_at,
      contact_verified_at,
      verification_status,
      application_submitted_at,
      legacy_verification_review_required
    ) VALUES (
      v_uid,
      NULL,
      'public_self_registration'::public.rider_registration_source,
      'pending_approval'::public.rider_approval_status,
      v_pilot_area,
      'okada',
      v_clean_plate,
      v_clean_model,
      v_clean_color,
      FALSE,
      v_channel,
      v_email_at,
      v_phone_at,
      v_contact_at,
      'pending_review'::public.rider_verification_status,
      v_now,
      FALSE
    )
    RETURNING public.riders.application_submitted_at INTO v_submitted_at;

    INSERT INTO public.rider_verification_history (
      rider_profile_id,
      event_type,
      actor_type,
      actor_user_id,
      actor_role,
      previous_verification_status,
      new_verification_status,
      previous_approval_status,
      new_approval_status,
      metadata
    ) VALUES (
      v_uid,
      'application_submitted'::public.rider_verification_event_type,
      'rider'::public.rider_history_actor_type,
      v_uid,
      'rider'::public.app_role,
      NULL,
      'pending_review'::public.rider_verification_status,
      NULL,
      'pending_approval'::public.rider_approval_status,
      pg_catalog.jsonb_build_object(
        'registration_source', 'public_self_registration',
        'contact_verification_channel', v_channel::text,
        'pilot_area_code', v_pilot_area
      )
    );
  END IF;

  RETURN QUERY
  SELECT
    r.profile_id,
    r.approval_status,
    r.verification_status,
    r.contact_verification_channel,
    r.contact_verified_at,
    r.pilot_area_code,
    r.registration_source,
    r.application_submitted_at
  FROM public.riders r
  WHERE r.profile_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_rider_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_rider_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 9b. public.sync_rider_contact_verification() — SECURITY DEFINER
--     Derives email_verified_at, phone_verified_at, contact_verification_channel, and
--     contact_verified_at strictly from current auth.users state (zero carry-over of
--     stale timestamps when Auth email/phone changes or becomes unverified).
CREATE OR REPLACE FUNCTION public.sync_rider_contact_verification()
RETURNS TABLE (
  profile_id UUID,
  contact_verification_channel public.rider_contact_verification_channel,
  email_verified_at TIMESTAMPTZ,
  phone_verified_at TIMESTAMPTZ,
  contact_verified_at TIMESTAMPTZ,
  updated BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_profile RECORD;
  v_rider RECORD;
  v_auth RECORD;
  v_is_google BOOLEAN := FALSE;
  v_email_at TIMESTAMPTZ;
  v_phone_at TIMESTAMPTZ;
  v_channel public.rider_contact_verification_channel;
  v_contact_at TIMESTAMPTZ;
  v_changed BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'Authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.role, p.account_status, p.phone
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF NOT FOUND OR v_profile.role <> 'rider'::public.app_role
     OR v_profile.account_status <> 'active'::public.account_status THEN
    RAISE EXCEPTION 'Active rider profile is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_rider
  FROM public.riders r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider application record does not exist.'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    u.email,
    u.email_confirmed_at,
    u.phone_confirmed_at,
    u.phone AS auth_phone,
    u.raw_app_meta_data,
    u.deleted_at,
    u.banned_until
  INTO v_auth
  FROM auth.users u
  WHERE u.id = v_uid;

  IF NOT FOUND OR v_auth.deleted_at IS NOT NULL
     OR (v_auth.banned_until IS NOT NULL AND v_auth.banned_until > v_now) THEN
    RAISE EXCEPTION 'Auth account is not active.'
      USING ERRCODE = '42501';
  END IF;

  v_is_google := (
    COALESCE(v_auth.raw_app_meta_data ->> 'provider', '') = 'google'
    OR COALESCE(v_auth.raw_app_meta_data -> 'providers', '[]'::jsonb) ? 'google'
  );

  -- Strictly derived from current auth.users only; never fall back to v_rider.*
  v_email_at := CASE
    WHEN v_auth.email_confirmed_at IS NOT NULL
     AND NULLIF(pg_catalog.btrim(v_auth.email), '') IS NOT NULL
    THEN v_auth.email_confirmed_at
    ELSE NULL
  END;

  v_phone_at := CASE
    WHEN v_auth.phone_confirmed_at IS NOT NULL
     AND NULLIF(pg_catalog.btrim(v_auth.auth_phone), '') IS NOT NULL
     AND NULLIF(pg_catalog.btrim(v_profile.phone), '') IS NOT NULL
     AND pg_catalog.ltrim(pg_catalog.btrim(v_auth.auth_phone), '+')
         = pg_catalog.ltrim(pg_catalog.btrim(v_profile.phone), '+')
    THEN v_auth.phone_confirmed_at
    ELSE NULL
  END;

  IF v_phone_at IS NOT NULL THEN
    v_channel := 'phone'::public.rider_contact_verification_channel;
    v_contact_at := v_phone_at;
  ELSIF v_email_at IS NOT NULL AND v_is_google THEN
    v_channel := 'google'::public.rider_contact_verification_channel;
    v_contact_at := v_email_at;
  ELSIF v_email_at IS NOT NULL THEN
    v_channel := 'email'::public.rider_contact_verification_channel;
    v_contact_at := v_email_at;
  ELSE
    v_channel := 'none'::public.rider_contact_verification_channel;
    v_contact_at := NULL;
  END IF;

  -- Verified riders cannot drop to channel = 'none' via self-service sync without admin review
  IF v_rider.verification_status = 'verified'::public.rider_verification_status
     AND (v_channel = 'none'::public.rider_contact_verification_channel OR v_contact_at IS NULL) THEN
    RAISE EXCEPTION 'Current Auth account has no verified contact channel; administrator review is required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_channel IS DISTINCT FROM v_rider.contact_verification_channel
     OR v_email_at IS DISTINCT FROM v_rider.email_verified_at
     OR v_phone_at IS DISTINCT FROM v_rider.phone_verified_at
     OR v_contact_at IS DISTINCT FROM v_rider.contact_verified_at THEN
    UPDATE public.riders
    SET
      contact_verification_channel = v_channel,
      email_verified_at = v_email_at,
      phone_verified_at = v_phone_at,
      contact_verified_at = v_contact_at
    WHERE profile_id = v_uid;

    v_changed := TRUE;

    IF v_channel <> 'none'::public.rider_contact_verification_channel
       AND v_contact_at IS NOT NULL THEN
      INSERT INTO public.rider_verification_history (
        rider_profile_id,
        event_type,
        actor_type,
        actor_user_id,
        actor_role,
        previous_verification_status,
        new_verification_status,
        previous_approval_status,
        new_approval_status,
        metadata
      ) VALUES (
        v_uid,
        'contact_verified'::public.rider_verification_event_type,
        'rider'::public.rider_history_actor_type,
        v_uid,
        'rider'::public.app_role,
        v_rider.verification_status,
        v_rider.verification_status,
        v_rider.approval_status,
        v_rider.approval_status,
        pg_catalog.jsonb_build_object(
          'previous_channel', v_rider.contact_verification_channel::text,
          'new_channel', v_channel::text
        )
      );
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    r.profile_id,
    r.contact_verification_channel,
    r.email_verified_at,
    r.phone_verified_at,
    r.contact_verified_at,
    v_changed AS updated
  FROM public.riders r
  WHERE r.profile_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_rider_contact_verification() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_rider_contact_verification() TO authenticated;

-- -----------------------------------------------------------------------------
-- 10. Single Approved Server-Side Administrator Review Pathway
-- -----------------------------------------------------------------------------

-- 10a. Internal SECURITY DEFINER implementation (service_role only)
CREATE OR REPLACE FUNCTION app_private.execute_admin_rider_review(
  p_admin_user_id UUID,
  p_rider_profile_id UUID,
  p_action TEXT,
  p_reason TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_server_ip_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  rider_profile_id UUID,
  approval_status public.rider_approval_status,
  verification_status public.rider_verification_status,
  identity_verified_at TIMESTAMPTZ,
  eligibility_verified_at TIMESTAMPTZ,
  verified_by_admin_id UUID,
  verified_at TIMESTAMPTZ,
  approved_by_admin_id UUID,
  approved_at TIMESTAMPTZ,
  legacy_verification_review_required BOOLEAN,
  is_online BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_clean_action TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_action, '')));
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
  v_clean_notes TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '');
  v_clean_ip_hash TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_server_ip_hash, '')), '');
  v_admin RECORD;
  v_rider RECORD;
  v_target_profile RECORD;
  v_before JSONB;
  v_after JSONB;
  v_new_approval public.rider_approval_status;
  v_new_verification public.rider_verification_status;
  v_new_identity_at TIMESTAMPTZ;
  v_new_eligibility_at TIMESTAMPTZ;
  v_new_verified_by UUID;
  v_new_verified_at TIMESTAMPTZ;
  v_new_approved_by UUID;
  v_new_approved_at TIMESTAMPTZ;
  v_new_rejection_reason TEXT;
  v_new_notes TEXT;
  v_new_legacy_flag BOOLEAN;
  v_new_is_online BOOLEAN;
  v_primary_event public.rider_verification_event_type;
  v_secondary_event public.rider_verification_event_type := NULL;
BEGIN
  IF p_admin_user_id IS NULL OR p_rider_profile_id IS NULL THEN
    RAISE EXCEPTION 'Administrator ID and target rider profile ID are required.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NOT NULL AND pg_catalog.char_length(v_clean_reason) > 500 THEN
    RAISE EXCEPTION 'Reason exceeds maximum length of 500 characters.'
      USING ERRCODE = '22001';
  END IF;

  IF v_clean_notes IS NOT NULL AND pg_catalog.char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'Notes exceed maximum length of 1000 characters.'
      USING ERRCODE = '22001';
  END IF;

  IF v_clean_ip_hash IS NOT NULL AND v_clean_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid server IP hash format.'
      USING ERRCODE = '22023';
  END IF;

  -- Re-verify active, non-anonymous, non-banned administrator in DB + Auth
  SELECT
    p.id,
    p.role,
    p.account_status,
    COALESCE(u.is_anonymous, FALSE) AS is_anonymous,
    u.deleted_at,
    u.banned_until
  INTO v_admin
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.id = p_admin_user_id;

  IF NOT FOUND
     OR v_admin.role <> 'admin'::public.app_role
     OR v_admin.account_status <> 'active'::public.account_status
     OR v_admin.is_anonymous
     OR v_admin.deleted_at IS NOT NULL
     OR (v_admin.banned_until IS NOT NULL AND v_admin.banned_until > v_now) THEN
    RAISE EXCEPTION 'Active non-anonymous administrator account is required.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock target rider row
  SELECT *
  INTO v_rider
  FROM public.riders r
  WHERE r.profile_id = p_rider_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider record not found.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.role, p.account_status
  INTO v_target_profile
  FROM public.profiles p
  WHERE p.id = p_rider_profile_id;

  IF NOT FOUND OR v_target_profile.role <> 'rider'::public.app_role THEN
    RAISE EXCEPTION 'Target profile is not a rider account.'
      USING ERRCODE = '22023';
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'approval_status', v_rider.approval_status::text,
    'verification_status', v_rider.verification_status::text,
    'contact_verification_channel', v_rider.contact_verification_channel::text,
    'contact_verified_at', v_rider.contact_verified_at,
    'identity_verified_at', v_rider.identity_verified_at,
    'eligibility_verified_at', v_rider.eligibility_verified_at,
    'verified_by_admin_id', v_rider.verified_by_admin_id,
    'verified_at', v_rider.verified_at,
    'approved_by_admin_id', v_rider.approved_by_admin_id,
    'approved_at', v_rider.approved_at,
    'legacy_verification_review_required', v_rider.legacy_verification_review_required,
    'is_online', v_rider.is_online
  );

  -- Default next values to current values
  v_new_approval := v_rider.approval_status;
  v_new_verification := v_rider.verification_status;
  v_new_identity_at := v_rider.identity_verified_at;
  v_new_eligibility_at := v_rider.eligibility_verified_at;
  v_new_verified_by := v_rider.verified_by_admin_id;
  v_new_verified_at := v_rider.verified_at;
  v_new_approved_by := v_rider.approved_by_admin_id;
  v_new_approved_at := v_rider.approved_at;
  v_new_rejection_reason := v_rider.rejection_reason;
  v_new_notes := COALESCE(v_clean_notes, v_rider.verification_notes);
  v_new_legacy_flag := v_rider.legacy_verification_review_required;
  v_new_is_online := v_rider.is_online;

  -- State machine transitions
  IF v_clean_action = 'verify_identity' THEN
    IF v_rider.approval_status = 'rejected'::public.rider_approval_status
       OR v_rider.verification_status = 'rejected'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Rejected applications must be explicitly reopened before verification checks.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.identity_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Rider identity is already verified.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.contact_verification_channel = 'none'::public.rider_contact_verification_channel
       OR v_rider.contact_verified_at IS NULL THEN
      RAISE EXCEPTION 'Contact ownership must be verified before recording identity verification.'
        USING ERRCODE = '22023';
    END IF;

    v_new_identity_at := v_now;
    v_primary_event := 'identity_verified'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'verify_eligibility' THEN
    IF v_rider.approval_status = 'rejected'::public.rider_approval_status
       OR v_rider.verification_status = 'rejected'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Rejected applications must be explicitly reopened before verification checks.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.eligibility_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Rider operating eligibility is already verified.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.contact_verification_channel = 'none'::public.rider_contact_verification_channel
       OR v_rider.contact_verified_at IS NULL THEN
      RAISE EXCEPTION 'Contact ownership must be verified before recording eligibility verification.'
        USING ERRCODE = '22023';
    END IF;

    v_new_eligibility_at := v_now;
    v_primary_event := 'eligibility_verified'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'complete_verification' THEN
    IF v_rider.verification_status = 'verified'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Rider verification is already completed.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.approval_status = 'rejected'::public.rider_approval_status
       OR v_rider.verification_status = 'rejected'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Rejected applications must be explicitly reopened before completing verification.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.contact_verification_channel = 'none'::public.rider_contact_verification_channel
       OR v_rider.contact_verified_at IS NULL
       OR v_rider.identity_verified_at IS NULL
       OR v_rider.eligibility_verified_at IS NULL THEN
      RAISE EXCEPTION 'Contact, identity, and eligibility checks must all be completed before marking verification complete.'
        USING ERRCODE = '22023';
    END IF;

    v_new_verification := 'verified'::public.rider_verification_status;
    v_new_verified_by := p_admin_user_id;
    v_new_verified_at := v_now;
    v_new_legacy_flag := FALSE;
    -- Preserves original approval_status, approved_by_admin_id, and approved_at for legacy approved riders
    v_primary_event := 'verification_completed'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'reject_verification' THEN
    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A rejection reason of at least 5 characters is required.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.verification_status = 'rejected'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Rider verification is already rejected.'
        USING ERRCODE = '22023';
    END IF;

    v_new_verification := 'rejected'::public.rider_verification_status;
    v_new_identity_at := NULL;
    v_new_eligibility_at := NULL;
    v_new_verified_by := NULL;
    v_new_verified_at := NULL;
    v_new_legacy_flag := FALSE;
    v_new_rejection_reason := v_clean_reason;
    v_new_is_online := FALSE;
    v_primary_event := 'verification_rejected'::public.rider_verification_event_type;

    IF v_rider.approval_status = 'pending_approval'::public.rider_approval_status THEN
      v_new_approval := 'rejected'::public.rider_approval_status;
      v_secondary_event := 'application_rejected'::public.rider_verification_event_type;
    ELSIF v_rider.approval_status = 'approved'::public.rider_approval_status THEN
      -- Approved (including legacy approved) riders are atomically suspended on verification rejection
      v_new_approval := 'suspended'::public.rider_approval_status;
      v_secondary_event := 'rider_suspended'::public.rider_verification_event_type;
    END IF;

  ELSIF v_clean_action = 'approve_rider' THEN
    IF v_rider.approval_status <> 'pending_approval'::public.rider_approval_status THEN
      RAISE EXCEPTION 'Only pending applications can be approved (current status: %).', v_rider.approval_status
        USING ERRCODE = '22023';
    END IF;
    IF v_target_profile.account_status <> 'active'::public.account_status THEN
      RAISE EXCEPTION 'Cannot approve a rider whose profile account is not active.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.verification_status <> 'verified'::public.rider_verification_status
       OR v_rider.contact_verification_channel = 'none'::public.rider_contact_verification_channel
       OR v_rider.contact_verified_at IS NULL
       OR v_rider.identity_verified_at IS NULL
       OR v_rider.eligibility_verified_at IS NULL
       OR v_rider.verified_by_admin_id IS NULL
       OR v_rider.verified_at IS NULL THEN
      RAISE EXCEPTION 'Rider must complete full verification before operational approval.'
        USING ERRCODE = '22023';
    END IF;

    v_new_approval := 'approved'::public.rider_approval_status;
    v_new_approved_by := p_admin_user_id;
    v_new_approved_at := v_now;
    v_new_rejection_reason := NULL;
    v_new_is_online := FALSE;
    v_primary_event := 'rider_approved'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'reject_application' THEN
    IF v_rider.approval_status <> 'pending_approval'::public.rider_approval_status THEN
      RAISE EXCEPTION 'Only pending applications can be rejected (current status: %).', v_rider.approval_status
        USING ERRCODE = '22023';
    END IF;
    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A rejection reason of at least 5 characters is required.'
        USING ERRCODE = '22023';
    END IF;

    v_new_approval := 'rejected'::public.rider_approval_status;
    v_new_rejection_reason := v_clean_reason;
    v_new_is_online := FALSE;
    v_primary_event := 'application_rejected'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'reopen_application' THEN
    IF v_rider.approval_status <> 'rejected'::public.rider_approval_status
       AND v_rider.verification_status <> 'rejected'::public.rider_verification_status THEN
      RAISE EXCEPTION 'Only rejected applications or rejected verifications can be reopened.'
        USING ERRCODE = '22023';
    END IF;
    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A reopen reason of at least 5 characters is required.'
        USING ERRCODE = '22023';
    END IF;
    IF v_target_profile.account_status <> 'active'::public.account_status THEN
      RAISE EXCEPTION 'Cannot reopen an application for an inactive account.'
        USING ERRCODE = '22023';
    END IF;

    -- Clear prior verification stamps so checks must be freshly completed
    v_new_verification := 'pending_review'::public.rider_verification_status;
    v_new_identity_at := NULL;
    v_new_eligibility_at := NULL;
    v_new_verified_by := NULL;
    v_new_verified_at := NULL;
    v_new_legacy_flag := FALSE;
    v_new_rejection_reason := NULL;
    v_new_is_online := FALSE;

    -- Suspended riders stay suspended until freshly verified AND explicitly reinstated
    IF v_rider.approval_status = 'rejected'::public.rider_approval_status THEN
      v_new_approval := 'pending_approval'::public.rider_approval_status;
      v_new_approved_by := NULL;
      v_new_approved_at := NULL;
    END IF;

    v_primary_event := 'application_reopened'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'suspend_rider' THEN
    IF v_rider.approval_status <> 'approved'::public.rider_approval_status THEN
      RAISE EXCEPTION 'Only approved riders can be suspended (current status: %).', v_rider.approval_status
        USING ERRCODE = '22023';
    END IF;
    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A suspension reason of at least 5 characters is required.'
        USING ERRCODE = '22023';
    END IF;

    v_new_approval := 'suspended'::public.rider_approval_status;
    v_new_rejection_reason := v_clean_reason;
    v_new_is_online := FALSE;
    v_primary_event := 'rider_suspended'::public.rider_verification_event_type;

  ELSIF v_clean_action = 'reinstate_rider' THEN
    IF v_rider.approval_status <> 'suspended'::public.rider_approval_status THEN
      RAISE EXCEPTION 'Only suspended riders can be reinstated (current status: %).', v_rider.approval_status
        USING ERRCODE = '22023';
    END IF;
    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A reinstatement reason of at least 5 characters is required.'
        USING ERRCODE = '22023';
    END IF;
    IF v_target_profile.account_status <> 'active'::public.account_status THEN
      RAISE EXCEPTION 'Cannot reinstate a rider whose profile account is not active.'
        USING ERRCODE = '22023';
    END IF;
    IF v_rider.verification_status <> 'verified'::public.rider_verification_status
       OR v_rider.contact_verification_channel = 'none'::public.rider_contact_verification_channel
       OR v_rider.contact_verified_at IS NULL
       OR v_rider.identity_verified_at IS NULL
       OR v_rider.eligibility_verified_at IS NULL
       OR v_rider.verified_by_admin_id IS NULL
       OR v_rider.verified_at IS NULL THEN
      RAISE EXCEPTION 'Suspended riders must have completed verification before reinstatement.'
        USING ERRCODE = '22023';
    END IF;

    v_new_approval := 'approved'::public.rider_approval_status;
    v_new_approved_by := p_admin_user_id;
    v_new_approved_at := v_now;
    v_new_rejection_reason := NULL;
    v_new_is_online := FALSE;
    v_primary_event := 'rider_reinstated'::public.rider_verification_event_type;

  ELSE
    RAISE EXCEPTION 'Unsupported rider review action: %.', v_clean_action
      USING ERRCODE = '22023';
  END IF;

  -- Apply rider transition atomically
  UPDATE public.riders
  SET
    approval_status = v_new_approval,
    verification_status = v_new_verification,
    identity_verified_at = v_new_identity_at,
    eligibility_verified_at = v_new_eligibility_at,
    verified_by_admin_id = v_new_verified_by,
    verified_at = v_new_verified_at,
    approved_by_admin_id = v_new_approved_by,
    approved_at = v_new_approved_at,
    rejection_reason = v_new_rejection_reason,
    verification_notes = v_new_notes,
    legacy_verification_review_required = v_new_legacy_flag,
    is_online = v_new_is_online
  WHERE profile_id = p_rider_profile_id;

  -- Append primary immutable verification history row
  INSERT INTO public.rider_verification_history (
    rider_profile_id,
    event_type,
    actor_type,
    actor_user_id,
    actor_role,
    previous_verification_status,
    new_verification_status,
    previous_approval_status,
    new_approval_status,
    reason,
    notes,
    metadata
  ) VALUES (
    p_rider_profile_id,
    v_primary_event,
    'admin'::public.rider_history_actor_type,
    p_admin_user_id,
    'admin'::public.app_role,
    v_rider.verification_status,
    v_new_verification,
    v_rider.approval_status,
    CASE WHEN v_secondary_event IS NULL THEN v_new_approval ELSE v_rider.approval_status END,
    v_clean_reason,
    v_clean_notes,
    pg_catalog.jsonb_build_object('action', v_clean_action)
  );

  -- Append paired secondary history event when rejection also rejects/suspends operational access
  IF v_secondary_event IS NOT NULL THEN
    INSERT INTO public.rider_verification_history (
      rider_profile_id,
      event_type,
      actor_type,
      actor_user_id,
      actor_role,
      previous_verification_status,
      new_verification_status,
      previous_approval_status,
      new_approval_status,
      reason,
      notes,
      metadata
    ) VALUES (
      p_rider_profile_id,
      v_secondary_event,
      'admin'::public.rider_history_actor_type,
      p_admin_user_id,
      'admin'::public.app_role,
      v_new_verification,
      v_new_verification,
      v_rider.approval_status,
      v_new_approval,
      v_clean_reason,
      v_clean_notes,
      pg_catalog.jsonb_build_object('triggered_by_action', v_clean_action)
    );
  END IF;

  v_after := pg_catalog.jsonb_build_object(
    'approval_status', v_new_approval::text,
    'verification_status', v_new_verification::text,
    'contact_verification_channel', v_rider.contact_verification_channel::text,
    'contact_verified_at', v_rider.contact_verified_at,
    'identity_verified_at', v_new_identity_at,
    'eligibility_verified_at', v_new_eligibility_at,
    'verified_by_admin_id', v_new_verified_by,
    'verified_at', v_new_verified_at,
    'approved_by_admin_id', v_new_approved_by,
    'approved_at', v_new_approved_at,
    'legacy_verification_review_required', v_new_legacy_flag,
    'is_online', v_new_is_online
  );

  -- Mandatory paired admin audit log entry
  INSERT INTO public.admin_audit_logs (
    admin_user_id,
    action,
    target_table,
    target_id,
    before_state,
    after_state,
    reason,
    ip_hash
  ) VALUES (
    p_admin_user_id,
    'rider_' || v_clean_action,
    'public.riders',
    p_rider_profile_id::text,
    v_before,
    v_after,
    v_clean_reason,
    v_clean_ip_hash
  );

  RETURN QUERY
  SELECT
    r.profile_id AS rider_profile_id,
    r.approval_status,
    r.verification_status,
    r.identity_verified_at,
    r.eligibility_verified_at,
    r.verified_by_admin_id,
    r.verified_at,
    r.approved_by_admin_id,
    r.approved_at,
    r.legacy_verification_review_required,
    r.is_online
  FROM public.riders r
  WHERE r.profile_id = p_rider_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION app_private.execute_admin_rider_review(UUID, UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.execute_admin_rider_review(UUID, UUID, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

-- 10b. Single public RPC entry point — SECURITY INVOKER + service_role ONLY.
--      Because this wrapper is SECURITY INVOKER, app_private.is_privileged_db_context()
--      evaluates the true calling role (rejecting any non-privileged caller even if
--      grants were ever misconfigured).
CREATE OR REPLACE FUNCTION public.admin_review_rider_application(
  p_admin_user_id UUID,
  p_rider_profile_id UUID,
  p_action TEXT,
  p_reason TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_server_ip_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  rider_profile_id UUID,
  approval_status public.rider_approval_status,
  verification_status public.rider_verification_status,
  identity_verified_at TIMESTAMPTZ,
  eligibility_verified_at TIMESTAMPTZ,
  verified_by_admin_id UUID,
  verified_at TIMESTAMPTZ,
  approved_by_admin_id UUID,
  approved_at TIMESTAMPTZ,
  legacy_verification_review_required BOOLEAN,
  is_online BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Administrator rider review must execute through the verified server API pathway.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT *
  FROM app_private.execute_admin_rider_review(
    p_admin_user_id,
    p_rider_profile_id,
    p_action,
    p_reason,
    p_notes,
    p_server_ip_hash
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_rider_application(UUID, UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_rider_application(UUID, UUID, TEXT, TEXT, TEXT, TEXT)
  TO service_role;
