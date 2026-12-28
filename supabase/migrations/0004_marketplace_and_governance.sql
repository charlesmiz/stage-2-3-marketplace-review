-- =============================================================================
-- Migration 0004: Ride Requests, Offers, Notifications, Events, Feedback,
--                 Admin Audit Logs, and Application Configuration
-- =============================================================================

-- 10. Ride Requests (Okada-only; trip MUST NOT begin before both parties agree)
CREATE TABLE IF NOT EXISTS public.ride_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  pilot_area_code TEXT NOT NULL DEFAULT 'ilorin-pilot-1',
  vehicle_type TEXT NOT NULL DEFAULT 'okada' CHECK (vehicle_type = 'okada'),
  pickup_landmark_id UUID NOT NULL REFERENCES public.landmarks(id) ON DELETE RESTRICT,
  dropoff_landmark_id UUID NOT NULL REFERENCES public.landmarks(id) ON DELETE RESTRICT,
  pickup_zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  dropoff_zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  pickup_note TEXT CHECK (pickup_note IS NULL OR char_length(pickup_note) <= 240),
  dropoff_note TEXT CHECK (dropoff_note IS NULL OR char_length(dropoff_note) <= 240),
  proposed_fare_ngn INTEGER NOT NULL CHECK (proposed_fare_ngn > 0),
  guidance_min_fare_ngn INTEGER CHECK (guidance_min_fare_ngn IS NULL OR guidance_min_fare_ngn > 0),
  guidance_recommended_fare_ngn INTEGER CHECK (guidance_recommended_fare_ngn IS NULL OR guidance_recommended_fare_ngn > 0),
  guidance_max_fare_ngn INTEGER CHECK (guidance_max_fare_ngn IS NULL OR guidance_max_fare_ngn > 0),
  agreed_fare_ngn INTEGER CHECK (agreed_fare_ngn IS NULL OR agreed_fare_ngn > 0),
  status public.ride_request_status NOT NULL DEFAULT 'open',
  matched_rider_id UUID REFERENCES public.riders(profile_id) ON DELETE SET NULL,
  customer_agreed_at TIMESTAMPTZ,
  rider_agreed_at TIMESTAMPTZ,
  cancelled_by_role public.app_role,
  cancellation_reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ride_distinct_landmarks CHECK (pickup_landmark_id <> dropoff_landmark_id),
  CONSTRAINT chk_ride_expiry_after_creation CHECK (expires_at > created_at),
  -- Product invariant: A trip MUST NOT begin before BOTH customer and rider agree
  CONSTRAINT chk_ride_mutual_agreement_before_trip CHECK (
    status NOT IN ('agreed', 'rider_en_route', 'in_progress', 'completed')
    OR (
      matched_rider_id IS NOT NULL
      AND agreed_fare_ngn IS NOT NULL
      AND customer_agreed_at IS NOT NULL
      AND rider_agreed_at IS NOT NULL
    )
  )
);

CREATE TRIGGER trg_ride_requests_updated_at
  BEFORE UPDATE ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_ride_requests_customer_created
  ON public.ride_requests (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ride_requests_matched_rider
  ON public.ride_requests (matched_rider_id, status)
  WHERE matched_rider_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ride_requests_pilot_open
  ON public.ride_requests (pilot_area_code, status, expires_at)
  WHERE status IN ('open', 'negotiating');

-- 11. Negotiation Offers
CREATE TABLE IF NOT EXISTS public.offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES public.riders(profile_id) ON DELETE RESTRICT,
  actor_type public.offer_actor_type NOT NULL,
  proposed_fare_ngn INTEGER NOT NULL CHECK (proposed_fare_ngn > 0),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 200),
  status public.offer_status NOT NULL DEFAULT 'pending',
  parent_offer_id UUID REFERENCES public.offers(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_offer_expiry_after_creation CHECK (expires_at > created_at)
);

CREATE TRIGGER trg_offers_updated_at
  BEFORE UPDATE ON public.offers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_offers_request_created
  ON public.offers (ride_request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_offers_rider_status
  ON public.offers (rider_id, status, created_at DESC);

-- 12. Request Notifications (defines which riders are authorized to see a request)
CREATE TABLE IF NOT EXISTS public.request_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES public.riders(profile_id) ON DELETE CASCADE,
  status public.notification_status NOT NULL DEFAULT 'queued',
  sent_at TIMESTAMPTZ,
  viewed_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_request_notification_rider UNIQUE (ride_request_id, rider_id),
  CONSTRAINT chk_notification_expiry_after_creation CHECK (expires_at > created_at)
);

CREATE TRIGGER trg_request_notifications_updated_at
  BEFORE UPDATE ON public.request_notifications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_request_notifications_rider_active
  ON public.request_notifications (rider_id, status, expires_at);

-- 13. Ride Request Events (immutable timeline log)
CREATE TABLE IF NOT EXISTS public.events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  actor_role public.app_role NOT NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (char_length(trim(event_type)) >= 2 AND char_length(event_type) <= 80),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_request_timeline
  ON public.events (ride_request_id, created_at ASC);

-- 14. Post-Trip / Marketplace Feedback
CREATE TABLE IF NOT EXISTS public.feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  author_role public.app_role NOT NULL CHECK (author_role IN ('customer', 'rider')),
  author_customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  author_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  subject_type public.feedback_subject_type NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT CHECK (comment IS NULL OR char_length(comment) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_feedback_author_identity CHECK (
    (author_role = 'customer' AND author_customer_id IS NOT NULL AND author_user_id IS NULL)
    OR (author_role = 'rider' AND author_user_id IS NOT NULL AND author_customer_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_feedback_request
  ON public.feedback (ride_request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_customer
  ON public.feedback (author_customer_id)
  WHERE author_customer_id IS NOT NULL;

-- 15. Admin Audit Logs (strictly append-only)
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (char_length(trim(action)) >= 2 AND char_length(action) <= 100),
  target_table TEXT NOT NULL CHECK (char_length(trim(target_table)) >= 2 AND char_length(target_table) <= 80),
  target_id TEXT,
  before_state JSONB,
  after_state JSONB,
  reason TEXT,
  ip_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin_action
  ON public.admin_audit_logs (admin_user_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target
  ON public.admin_audit_logs (target_table, target_id);

-- 16. Application Configuration
CREATE TABLE IF NOT EXISTS public.app_config (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9][a-z0-9_.-]{1,80}$'),
  value JSONB NOT NULL,
  description TEXT,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_app_config_updated_at
  BEFORE UPDATE ON public.app_config
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_app_config_public
  ON public.app_config (is_public);
