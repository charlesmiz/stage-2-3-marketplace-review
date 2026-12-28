-- =============================================================================
-- Migration 0003: Zones, Verified Landmarks, and Directional Fare Guidance
-- Note: Zero fabricated landmarks, fares, or coordinates are seeded here.
--       All pilot records must be created and verified by an administrator.
-- =============================================================================

-- 6. Pilot Area Zones
CREATE TABLE IF NOT EXISTS public.zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pilot_area_code TEXT NOT NULL DEFAULT 'ilorin-pilot-1',
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,48}$'),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 100),
  description TEXT,
  boundary_geojson JSONB,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_zones_updated_at
  BEFORE UPDATE ON public.zones
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_zones_pilot_active
  ON public.zones (pilot_area_code, is_active);

-- 7. Verified Landmarks
CREATE TABLE IF NOT EXISTS public.landmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 140),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,140}$'),
  landmark_type TEXT NOT NULL DEFAULT 'general' CHECK (char_length(trim(landmark_type)) >= 2),
  address_note TEXT,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_landmark_verification_consistency CHECK (
    (is_verified = TRUE AND verified_by_admin_id IS NOT NULL AND verified_at IS NOT NULL)
    OR (is_verified = FALSE)
  )
);

CREATE TRIGGER trg_landmarks_updated_at
  BEFORE UPDATE ON public.landmarks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_landmarks_zone_verified_active
  ON public.landmarks (zone_id, is_verified, is_active);

CREATE INDEX IF NOT EXISTS idx_landmarks_coordinates
  ON public.landmarks (latitude, longitude)
  WHERE is_verified = TRUE AND is_active = TRUE;

-- 8. Directional Route Prices (Origin Landmark -> Destination Landmark)
-- Directional by design: (A -> B) is distinct from (B -> A)
CREATE TABLE IF NOT EXISTS public.directional_route_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  origin_landmark_id UUID NOT NULL REFERENCES public.landmarks(id) ON DELETE RESTRICT,
  destination_landmark_id UUID NOT NULL REFERENCES public.landmarks(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  min_fare_ngn INTEGER NOT NULL CHECK (min_fare_ngn > 0),
  recommended_fare_ngn INTEGER NOT NULL CHECK (recommended_fare_ngn > 0),
  max_fare_ngn INTEGER NOT NULL CHECK (max_fare_ngn > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_directional_route_pair UNIQUE (origin_landmark_id, destination_landmark_id),
  CONSTRAINT chk_directional_route_distinct_endpoints CHECK (origin_landmark_id <> destination_landmark_id),
  CONSTRAINT chk_directional_route_fare_bounds CHECK (
    min_fare_ngn <= recommended_fare_ngn AND recommended_fare_ngn <= max_fare_ngn
  )
);

CREATE TRIGGER trg_directional_route_prices_updated_at
  BEFORE UPDATE ON public.directional_route_prices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_directional_route_prices_lookup
  ON public.directional_route_prices (origin_landmark_id, destination_landmark_id)
  WHERE is_active = TRUE;

-- 9. Directional Zone Prices (Origin Zone -> Destination Zone; supports intra-zone too)
-- Directional by design: (Zone A -> Zone B) is distinct from (Zone B -> Zone A)
CREATE TABLE IF NOT EXISTS public.directional_zone_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  origin_zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  destination_zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  min_fare_ngn INTEGER NOT NULL CHECK (min_fare_ngn > 0),
  recommended_fare_ngn INTEGER NOT NULL CHECK (recommended_fare_ngn > 0),
  max_fare_ngn INTEGER NOT NULL CHECK (max_fare_ngn > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_directional_zone_pair UNIQUE (origin_zone_id, destination_zone_id),
  CONSTRAINT chk_directional_zone_fare_bounds CHECK (
    min_fare_ngn <= recommended_fare_ngn AND recommended_fare_ngn <= max_fare_ngn
  )
);

CREATE TRIGGER trg_directional_zone_prices_updated_at
  BEFORE UPDATE ON public.directional_zone_prices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_directional_zone_prices_lookup
  ON public.directional_zone_prices (origin_zone_id, destination_zone_id)
  WHERE is_active = TRUE;
