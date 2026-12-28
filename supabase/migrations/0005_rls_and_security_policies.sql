-- =============================================================================
-- Migration 0005: Row Level Security (RLS), Access Helpers, and Privileges
-- Security Invariants:
--   1. Customer cannot access another customer's data.
--   2. Riders cannot access unrelated ride requests (only notified or matched).
--   3. Unapproved riders cannot operate or view marketplace ride requests.
--   4. Only server-verified active administrators can manage privileged records.
--   5. Admin audit logs and ride events are append-only (no UPDATE/DELETE).
-- =============================================================================

-- Restrict default public/anon table grants on sensitive tables
REVOKE ALL ON public.profiles FROM anon;
REVOKE ALL ON public.invitations FROM anon, authenticated;
REVOKE ALL ON public.riders FROM anon;
REVOKE ALL ON public.customer_guest_sessions FROM anon, authenticated;
REVOKE ALL ON public.admin_audit_logs FROM anon;
REVOKE ALL ON public.request_notifications FROM anon;

-- Grant explicit minimal privileges where RLS enforces row-level boundaries
GRANT SELECT, INSERT, UPDATE ON public.invitations TO authenticated;
GRANT SELECT, INSERT ON public.admin_audit_logs TO authenticated;

-- -----------------------------------------------------------------------------
-- Security Helper Functions (SECURITY DEFINER with locked search_path)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.app_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid()
    AND p.account_status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_approved_rider()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    INNER JOIN public.riders r ON r.profile_id = p.id
    WHERE p.id = auth.uid()
      AND p.role = 'rider'
      AND p.account_status = 'active'
      AND r.approval_status = 'approved'
  );
$$;

-- Reads verified transaction-local customer context set exclusively by server-side
-- verified guest-session wrappers (SET LOCAL app.customer_id = '<uuid>').
CREATE OR REPLACE FUNCTION public.current_guest_customer_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_id TEXT;
BEGIN
  raw_id := NULLIF(current_setting('app.customer_id', true), '');
  IF raw_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN raw_id::UUID;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

-- Checks whether the currently authenticated approved rider has authorized access
-- to a specific ride request (either matched or explicitly notified).
CREATE OR REPLACE FUNCTION public.rider_has_request_access(p_ride_request_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_approved_rider() AND (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = p_ride_request_id
        AND rr.matched_rider_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.request_notifications rn
      WHERE rn.ride_request_id = p_ride_request_id
        AND rn.rider_id = auth.uid()
    )
  );
$$;

-- Server-only atomic guest session lookup & touch helper
CREATE OR REPLACE FUNCTION public.resolve_customer_guest_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  customer_id UUID,
  expires_at TIMESTAMPTZ,
  customer_status public.account_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.customer_guest_sessions s
  SET last_seen_at = NOW()
  FROM public.customers c
  WHERE s.customer_id = c.id
    AND s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > NOW()
    AND c.status = 'active'
  RETURNING s.id, s.customer_id, s.expires_at, c.status;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_customer_guest_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_customer_guest_session(TEXT) TO service_role;

-- -----------------------------------------------------------------------------
-- Enable & Force Row Level Security on ALL 16 Tables
-- -----------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.riders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.riders FORCE ROW LEVEL SECURITY;

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.customer_guest_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_guest_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zones FORCE ROW LEVEL SECURITY;

ALTER TABLE public.landmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.landmarks FORCE ROW LEVEL SECURITY;

ALTER TABLE public.directional_route_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directional_route_prices FORCE ROW LEVEL SECURITY;

ALTER TABLE public.directional_zone_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directional_zone_prices FORCE ROW LEVEL SECURITY;

ALTER TABLE public.ride_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_requests FORCE ROW LEVEL SECURITY;

ALTER TABLE public.offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.request_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_notifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events FORCE ROW LEVEL SECURITY;

ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback FORCE ROW LEVEL SECURITY;

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_config FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 1. profiles Policies
-- -----------------------------------------------------------------------------

CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_active_admin());

-- Non-admins may update only their own non-privileged profile fields (role & status immutable)
CREATE POLICY "profiles_update_own_non_privileged"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
    AND account_status = (SELECT p.account_status FROM public.profiles p WHERE p.id = auth.uid())
  );

CREATE POLICY "profiles_admin_manage_all"
  ON public.profiles FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 2. invitations Policies (Admin-only)
-- -----------------------------------------------------------------------------

CREATE POLICY "invitations_admin_all"
  ON public.invitations FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 3. riders Policies
-- -----------------------------------------------------------------------------

CREATE POLICY "riders_select_own_or_admin"
  ON public.riders FOR SELECT
  TO authenticated
  USING (profile_id = auth.uid() OR public.is_active_admin());

-- Rider may update own operational fields only; cannot alter approval_status or invitation_id
CREATE POLICY "riders_update_own_operational"
  ON public.riders FOR UPDATE
  TO authenticated
  USING (profile_id = auth.uid())
  WITH CHECK (
    profile_id = auth.uid()
    AND approval_status = (SELECT r.approval_status FROM public.riders r WHERE r.profile_id = auth.uid())
    AND invitation_id = (SELECT r.invitation_id FROM public.riders r WHERE r.profile_id = auth.uid())
    AND approved_by_admin_id IS NOT DISTINCT FROM (SELECT r.approved_by_admin_id FROM public.riders r WHERE r.profile_id = auth.uid())
    AND approved_at IS NOT DISTINCT FROM (SELECT r.approved_at FROM public.riders r WHERE r.profile_id = auth.uid())
    AND vehicle_type = 'okada'
  );

CREATE POLICY "riders_admin_manage_all"
  ON public.riders FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 4. customers Policies (Strict per-customer isolation)
-- -----------------------------------------------------------------------------

CREATE POLICY "customers_select_own_or_admin"
  ON public.customers FOR SELECT
  TO anon, authenticated
  USING (
    id = public.current_guest_customer_id()
    OR (auth.uid() IS NOT NULL AND profile_id = auth.uid())
    OR public.is_active_admin()
  );

CREATE POLICY "customers_update_own"
  ON public.customers FOR UPDATE
  TO anon, authenticated
  USING (
    id = public.current_guest_customer_id()
    OR (auth.uid() IS NOT NULL AND profile_id = auth.uid())
  )
  WITH CHECK (
    id = public.current_guest_customer_id()
    OR (auth.uid() IS NOT NULL AND profile_id = auth.uid())
  );

CREATE POLICY "customers_admin_manage_all"
  ON public.customers FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 5. customer_guest_sessions Policies (Server-managed only; admin read-only)
-- -----------------------------------------------------------------------------

CREATE POLICY "guest_sessions_admin_read_only"
  ON public.customer_guest_sessions FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 6 & 7. zones & landmarks Policies (Public read verified/active; Admin write)
-- -----------------------------------------------------------------------------

CREATE POLICY "zones_read_active"
  ON public.zones FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE OR public.is_active_admin());

CREATE POLICY "zones_admin_write"
  ON public.zones FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

CREATE POLICY "landmarks_read_verified_active"
  ON public.landmarks FOR SELECT
  TO anon, authenticated
  USING ((is_verified = TRUE AND is_active = TRUE) OR public.is_active_admin());

CREATE POLICY "landmarks_admin_write"
  ON public.landmarks FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 8 & 9. directional_route_prices & directional_zone_prices Policies
-- -----------------------------------------------------------------------------

CREATE POLICY "route_prices_read_active"
  ON public.directional_route_prices FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE OR public.is_active_admin());

CREATE POLICY "route_prices_admin_write"
  ON public.directional_route_prices FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

CREATE POLICY "zone_prices_read_active"
  ON public.directional_zone_prices FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE OR public.is_active_admin());

CREATE POLICY "zone_prices_admin_write"
  ON public.directional_zone_prices FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 10. ride_requests Policies (Customer-owned; Rider notified/matched only)
-- -----------------------------------------------------------------------------

CREATE POLICY "ride_requests_customer_select_own"
  ON public.ride_requests FOR SELECT
  TO anon, authenticated
  USING (customer_id = public.current_guest_customer_id());

CREATE POLICY "ride_requests_customer_insert_own"
  ON public.ride_requests FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    customer_id = public.current_guest_customer_id()
    AND vehicle_type = 'okada'
  );

CREATE POLICY "ride_requests_customer_update_own"
  ON public.ride_requests FOR UPDATE
  TO anon, authenticated
  USING (customer_id = public.current_guest_customer_id())
  WITH CHECK (
    customer_id = public.current_guest_customer_id()
    AND vehicle_type = 'okada'
  );

CREATE POLICY "ride_requests_rider_select_authorized"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (public.rider_has_request_access(id));

CREATE POLICY "ride_requests_admin_all"
  ON public.ride_requests FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 11. offers Policies (Scoped to request owner or authorized approved rider)
-- -----------------------------------------------------------------------------

CREATE POLICY "offers_customer_select_own_requests"
  ON public.offers FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.customer_id = public.current_guest_customer_id()
    )
  );

CREATE POLICY "offers_customer_insert_own_requests"
  ON public.offers FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    actor_type = 'customer'
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.customer_id = public.current_guest_customer_id()
    )
  );

CREATE POLICY "offers_rider_select_own"
  ON public.offers FOR SELECT
  TO authenticated
  USING (
    public.is_approved_rider()
    AND rider_id = auth.uid()
    AND public.rider_has_request_access(ride_request_id)
  );

CREATE POLICY "offers_rider_insert_own"
  ON public.offers FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_approved_rider()
    AND actor_type = 'rider'
    AND rider_id = auth.uid()
    AND public.rider_has_request_access(ride_request_id)
  );

CREATE POLICY "offers_admin_all"
  ON public.offers FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 12. request_notifications Policies (Rider reads/acknowledges own only)
-- -----------------------------------------------------------------------------

CREATE POLICY "request_notifications_rider_select_own"
  ON public.request_notifications FOR SELECT
  TO authenticated
  USING (public.is_approved_rider() AND rider_id = auth.uid());

CREATE POLICY "request_notifications_rider_update_own"
  ON public.request_notifications FOR UPDATE
  TO authenticated
  USING (public.is_approved_rider() AND rider_id = auth.uid())
  WITH CHECK (public.is_approved_rider() AND rider_id = auth.uid());

CREATE POLICY "request_notifications_admin_all"
  ON public.request_notifications FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 13. events Policies (Read-scoped to participants; append-only)
-- -----------------------------------------------------------------------------

CREATE POLICY "events_customer_select_own_requests"
  ON public.events FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = events.ride_request_id
        AND rr.customer_id = public.current_guest_customer_id()
    )
  );

CREATE POLICY "events_rider_select_authorized"
  ON public.events FOR SELECT
  TO authenticated
  USING (public.rider_has_request_access(ride_request_id));

CREATE POLICY "events_admin_select_and_insert"
  ON public.events FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

CREATE POLICY "events_admin_insert_only"
  ON public.events FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 14. feedback Policies (Author isolated; Admin read)
-- -----------------------------------------------------------------------------

CREATE POLICY "feedback_customer_select_own"
  ON public.feedback FOR SELECT
  TO anon, authenticated
  USING (
    author_role = 'customer'
    AND author_customer_id = public.current_guest_customer_id()
  );

CREATE POLICY "feedback_customer_insert_own"
  ON public.feedback FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    author_role = 'customer'
    AND author_customer_id = public.current_guest_customer_id()
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = feedback.ride_request_id
        AND rr.customer_id = public.current_guest_customer_id()
    )
  );

CREATE POLICY "feedback_rider_select_own"
  ON public.feedback FOR SELECT
  TO authenticated
  USING (
    public.is_approved_rider()
    AND author_role = 'rider'
    AND author_user_id = auth.uid()
  );

CREATE POLICY "feedback_rider_insert_own"
  ON public.feedback FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_approved_rider()
    AND author_role = 'rider'
    AND author_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = feedback.ride_request_id
        AND rr.matched_rider_id = auth.uid()
    )
  );

CREATE POLICY "feedback_admin_select_all"
  ON public.feedback FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- -----------------------------------------------------------------------------
-- 15. admin_audit_logs Policies (Admin append-only; UPDATE/DELETE denied)
-- -----------------------------------------------------------------------------

CREATE POLICY "admin_audit_logs_admin_select"
  ON public.admin_audit_logs FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

CREATE POLICY "admin_audit_logs_admin_insert_only"
  ON public.admin_audit_logs FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_admin()
    AND admin_user_id = auth.uid()
  );

-- -----------------------------------------------------------------------------
-- 16. app_config Policies (Public reads is_public=true; Admin full control)
-- -----------------------------------------------------------------------------

CREATE POLICY "app_config_read_public"
  ON public.app_config FOR SELECT
  TO anon, authenticated
  USING (is_public = TRUE OR public.is_active_admin());

CREATE POLICY "app_config_admin_write"
  ON public.app_config FOR ALL
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());
