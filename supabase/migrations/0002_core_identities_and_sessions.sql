-- =============================================================================
-- Migration 0002: Profiles, Invitations, Riders, Customers, and Guest Sessions
-- =============================================================================

-- 1. Profiles & Roles (1:1 with Supabase auth.users for riders and admins)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL DEFAULT 'rider',
  account_status public.account_status NOT NULL DEFAULT 'active',
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2 AND char_length(full_name) <= 120),
  phone TEXT UNIQUE CHECK (phone IS NULL OR char_length(trim(phone)) >= 7),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_profiles_role_status
  ON public.profiles (role, account_status);

-- 2. Administrator-issued Rider Invitations
CREATE TABLE IF NOT EXISTS public.invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  code_prefix TEXT NOT NULL CHECK (char_length(code_prefix) BETWEEN 4 AND 12),
  invited_full_name TEXT CHECK (invited_full_name IS NULL OR char_length(invited_full_name) <= 120),
  invited_phone TEXT NOT NULL CHECK (char_length(trim(invited_phone)) >= 7),
  invited_email TEXT CHECK (invited_email IS NULL OR position('@' IN invited_email) > 1),
  pilot_area_code TEXT NOT NULL DEFAULT 'ilorin-pilot-1',
  status public.invitation_status NOT NULL DEFAULT 'pending',
  issued_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  redeemed_by_user_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  redeemed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_invitation_expiry_after_creation CHECK (expires_at > created_at),
  CONSTRAINT chk_invitation_redemption_consistency CHECK (
    (status = 'redeemed' AND redeemed_by_user_id IS NOT NULL AND redeemed_at IS NOT NULL)
    OR (status <> 'redeemed')
  ),
  CONSTRAINT chk_invitation_revocation_consistency CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked')
  )
);

CREATE TRIGGER trg_invitations_updated_at
  BEFORE UPDATE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_invitations_status_expires
  ON public.invitations (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_invitations_invited_phone
  ON public.invitations (invited_phone);
CREATE INDEX IF NOT EXISTS idx_invitations_issued_by
  ON public.invitations (issued_by_admin_id);

-- 3. Riders & Rider Approval (Phase 1 supports okada only, requires admin invitation)
CREATE TABLE IF NOT EXISTS public.riders (
  profile_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitation_id UUID NOT NULL UNIQUE REFERENCES public.invitations(id) ON DELETE RESTRICT,
  approval_status public.rider_approval_status NOT NULL DEFAULT 'pending_approval',
  approved_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  pilot_area_code TEXT NOT NULL DEFAULT 'ilorin-pilot-1',
  vehicle_type TEXT NOT NULL DEFAULT 'okada' CHECK (vehicle_type = 'okada'),
  plate_number TEXT UNIQUE CHECK (plate_number IS NULL OR char_length(trim(plate_number)) >= 4),
  bike_model TEXT,
  bike_color TEXT,
  is_online BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_rider_approval_consistency CHECK (
    (approval_status = 'approved' AND approved_by_admin_id IS NOT NULL AND approved_at IS NOT NULL)
    OR (approval_status <> 'approved')
  ),
  CONSTRAINT chk_rider_online_only_when_approved CHECK (
    is_online = FALSE OR approval_status = 'approved'
  )
);

CREATE TRIGGER trg_riders_updated_at
  BEFORE UPDATE ON public.riders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_riders_approval_online
  ON public.riders (pilot_area_code, approval_status, is_online);

-- 4. Customers (Guest-first in Phase 1; optionally linkable to a profile later)
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
  display_name TEXT CHECK (display_name IS NULL OR char_length(display_name) <= 80),
  contact_phone TEXT CHECK (contact_phone IS NULL OR char_length(trim(contact_phone)) >= 7),
  is_guest BOOLEAN NOT NULL DEFAULT TRUE,
  status public.account_status NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_customers_status
  ON public.customers (status);

-- 5. Server-Managed Customer Guest Sessions (opaque token hash only; never raw token)
CREATE TABLE IF NOT EXISTS public.customer_guest_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  user_agent_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_guest_session_expiry CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_guest_sessions_customer_active
  ON public.customer_guest_sessions (customer_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_guest_sessions_expires
  ON public.customer_guest_sessions (expires_at)
  WHERE revoked_at IS NULL;
