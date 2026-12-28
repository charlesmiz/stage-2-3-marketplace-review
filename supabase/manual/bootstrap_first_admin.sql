-- =============================================================================
-- ZOGBEM — One-Time Manual First Administrator Bootstrap Procedure
--
-- IMPORTANT:
--   1. Execute manually in the Supabase SQL Editor ONLY after creating the
--      dedicated administrator user in Supabase Authentication -> Users.
--   2. Replace every REPLACE_WITH_* placeholder below before running.
--   3. This script NEVER creates public admin signup and NEVER converts an
--      existing customer or rider profile into an administrator.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  -- REQUIRED: Replace these placeholders before executing
  v_admin_email TEXT := 'REPLACE_WITH_ADMIN_EMAIL@example.com';
  v_admin_full_name TEXT := 'REPLACE_WITH_ADMIN_FULL_NAME';
  v_admin_phone TEXT := NULL; -- Optional E.164 phone e.g. '+2348030000000'

  v_auth_user_id UUID;
  v_is_anonymous BOOLEAN;
  v_email_confirmed_at TIMESTAMPTZ;
  v_existing_role public.app_role;
  v_existing_status public.account_status;
BEGIN
  IF v_admin_email LIKE 'REPLACE_WITH_%' OR v_admin_full_name LIKE 'REPLACE_WITH_%' THEN
    RAISE EXCEPTION 'Replace all REPLACE_WITH_* placeholders before running bootstrap_first_admin.sql.';
  END IF;

  -- 1. Verify the Auth account exists, is non-anonymous, and has a confirmed email
  SELECT u.id, COALESCE(u.is_anonymous, FALSE), u.email_confirmed_at
  INTO v_auth_user_id, v_is_anonymous, v_email_confirmed_at
  FROM auth.users u
  WHERE lower(u.email) = lower(trim(v_admin_email))
  LIMIT 1;

  IF v_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'No auth.users record found for email %. Create the user in Supabase Auth first.', v_admin_email;
  END IF;

  IF v_is_anonymous THEN
    RAISE EXCEPTION 'Anonymous Auth users cannot be provisioned as administrators.';
  END IF;

  IF v_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Administrator Auth email % must be confirmed before provisioning.', v_admin_email;
  END IF;

  -- 2. Conflict check against existing public.profiles row
  SELECT p.role, p.account_status
  INTO v_existing_role, v_existing_status
  FROM public.profiles p
  WHERE p.id = v_auth_user_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_role <> 'admin' THEN
      RAISE EXCEPTION 'Refusing to convert existing % profile (%) into an administrator. Use a dedicated admin email.', v_existing_role, v_auth_user_id;
    END IF;

    IF v_existing_status <> 'active' THEN
      RAISE EXCEPTION 'Existing administrator profile (%) is %, not active. Review manually before reactivating.', v_auth_user_id, v_existing_status;
    END IF;

    RAISE NOTICE 'Administrator profile % (%) is already active. No changes made.', v_auth_user_id, v_admin_email;
    RETURN;
  END IF;

  -- 3. Provision active administrator profile
  INSERT INTO public.profiles (
    id,
    role,
    account_status,
    full_name,
    phone
  )
  VALUES (
    v_auth_user_id,
    'admin',
    'active',
    trim(v_admin_full_name),
    NULLIF(trim(COALESCE(v_admin_phone, '')), '')
  );

  -- 4. Append governance audit record
  INSERT INTO public.admin_audit_logs (
    admin_user_id,
    action,
    target_table,
    target_id,
    before_state,
    after_state,
    reason
  )
  VALUES (
    v_auth_user_id,
    'first_admin_bootstrapped',
    'profiles',
    v_auth_user_id::TEXT,
    NULL,
    jsonb_build_object(
      'role', 'admin',
      'account_status', 'active',
      'email', lower(trim(v_admin_email)),
      'full_name', trim(v_admin_full_name)
    ),
    'One-time manual first administrator provisioning'
  );

  RAISE NOTICE 'Successfully provisioned active administrator profile % (%).', v_auth_user_id, v_admin_email;
END $$;

COMMIT;

-- Read-only verification query
SELECT
  p.id,
  u.email,
  p.role,
  p.account_status,
  p.full_name,
  u.email_confirmed_at,
  p.created_at
FROM public.profiles p
INNER JOIN auth.users u ON u.id = p.id
WHERE p.role = 'admin'
ORDER BY p.created_at DESC;
