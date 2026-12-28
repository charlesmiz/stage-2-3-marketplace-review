-- =============================================================================
-- Migration 0012: Geographical Reference Catalogue & Hierarchical Zone-Ward Links
--
-- Architecture:
--   Nigeria -> State (geo_states) -> LGA (geo_lgas) -> Electoral/Operational Ward (geo_wards)
--   -> ZOGBEM Operational Service Zone (public.zones via public.zone_wards)
--
-- Non-negotiable product & security invariants:
--   1. Reference geography (states, LGAs, wards) is NEVER automatically an active
--      operational ZOGBEM service zone. `geo_wards` intentionally has NO operational
--      activation flag.
--   2. `public.zones` remains the sole operational service-zone table.
--   3. `public.zone_wards` supports many-to-many associations so a real neighbourhood
--      may span an administrative ward boundary and multiple independent zones may
--      exist within a single ward.
--   4. All new tables enable and force Row Level Security (RLS). Only verified active
--      administrators (`public.is_active_admin()`) may insert, update, or delete
--      reference geography or zone-ward associations.
--   5. Draft (inactive) zone-ward links are visible to active administrators only;
--      public/anon readers see links only for active service zones.
--   6. Preserves migrations 0001-0011, existing `public.zones`, legacy riders,
--      invitations, and audit immutability untouched.
--
-- IMPORTANT: Review before applying manually in Supabase SQL Editor.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Geographical Dataset Provenance Registry (`public.geo_datasets`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.geo_datasets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_key TEXT NOT NULL UNIQUE CHECK (dataset_key ~ '^[a-z0-9][a-z0-9._-]{1,100}$'),
  dataset_name TEXT NOT NULL CHECK (char_length(trim(dataset_name)) >= 2 AND char_length(dataset_name) <= 180),
  dataset_version TEXT NOT NULL CHECK (char_length(trim(dataset_version)) >= 1 AND char_length(dataset_version) <= 80),
  source_name TEXT NOT NULL CHECK (char_length(trim(source_name)) >= 2 AND char_length(source_name) <= 180),
  source_url TEXT,
  attribution TEXT NOT NULL CHECK (char_length(trim(attribution)) >= 2 AND char_length(attribution) <= 500),
  license_or_disclaimer TEXT NOT NULL DEFAULT 'Operational reference boundaries only; not legally certified cadastral boundaries.',
  last_imported_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  last_imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_geo_datasets_updated_at ON public.geo_datasets;
CREATE TRIGGER trg_geo_datasets_updated_at
  BEFORE UPDATE ON public.geo_datasets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. Reference States (`public.geo_states`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.geo_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL DEFAULT 'NG' CHECK (country_code = 'NG'),
  state_code TEXT NOT NULL UNIQUE CHECK (char_length(trim(state_code)) >= 1 AND char_length(state_code) <= 32),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 100),
  source_dataset_id UUID REFERENCES public.geo_datasets(id) ON DELETE RESTRICT,
  source_identifier TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_geo_states_updated_at ON public.geo_states;
CREATE TRIGGER trg_geo_states_updated_at
  BEFORE UPDATE ON public.geo_states
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_geo_states_name
  ON public.geo_states (lower(name));

-- -----------------------------------------------------------------------------
-- 3. Reference Local Government Areas (`public.geo_lgas`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.geo_lgas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  state_id UUID NOT NULL REFERENCES public.geo_states(id) ON DELETE RESTRICT,
  lga_code TEXT NOT NULL UNIQUE CHECK (char_length(trim(lga_code)) >= 1 AND char_length(lga_code) <= 48),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 120),
  source_dataset_id UUID REFERENCES public.geo_datasets(id) ON DELETE RESTRICT,
  source_identifier TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_geo_lgas_updated_at ON public.geo_lgas;
CREATE TRIGGER trg_geo_lgas_updated_at
  BEFORE UPDATE ON public.geo_lgas
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_geo_lgas_state_name
  ON public.geo_lgas (state_id, lower(name));

-- -----------------------------------------------------------------------------
-- 4. Reference Operational / Electoral Wards (`public.geo_wards`)
--    Intentionally carries NO operational activation switch.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.geo_wards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lga_id UUID NOT NULL REFERENCES public.geo_lgas(id) ON DELETE RESTRICT,
  ward_code TEXT NOT NULL UNIQUE CHECK (char_length(trim(ward_code)) >= 1 AND char_length(ward_code) <= 64),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 140),
  inec_ward_code TEXT,
  boundary_geojson JSONB NOT NULL CHECK (
    jsonb_typeof(boundary_geojson) = 'object'
    AND boundary_geojson->>'type' IN ('Polygon', 'MultiPolygon')
    AND jsonb_typeof(boundary_geojson->'coordinates') = 'array'
  ),
  bbox_min_lng DOUBLE PRECISION CHECK (bbox_min_lng IS NULL OR bbox_min_lng BETWEEN -180 AND 180),
  bbox_min_lat DOUBLE PRECISION CHECK (bbox_min_lat IS NULL OR bbox_min_lat BETWEEN -90 AND 90),
  bbox_max_lng DOUBLE PRECISION CHECK (bbox_max_lng IS NULL OR bbox_max_lng BETWEEN -180 AND 180),
  bbox_max_lat DOUBLE PRECISION CHECK (bbox_max_lat IS NULL OR bbox_max_lat BETWEEN -90 AND 90),
  source_dataset_id UUID REFERENCES public.geo_datasets(id) ON DELETE RESTRICT,
  source_identifier TEXT,
  source_properties JSONB NOT NULL DEFAULT '{}'::JSONB,
  imported_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_geo_wards_updated_at ON public.geo_wards;
CREATE TRIGGER trg_geo_wards_updated_at
  BEFORE UPDATE ON public.geo_wards
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_geo_wards_lga_name
  ON public.geo_wards (lga_id, lower(name));

CREATE INDEX IF NOT EXISTS idx_geo_wards_name_search
  ON public.geo_wards (lower(name));

-- -----------------------------------------------------------------------------
-- 5. Operational Zone <-> Reference Ward Association (`public.zone_wards`)
--    Many-to-many so a neighbourhood zone can span multiple wards and multiple
--    independent zones can exist within the same ward.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.zone_wards (
  zone_id UUID NOT NULL REFERENCES public.zones(id) ON DELETE CASCADE,
  ward_id UUID NOT NULL REFERENCES public.geo_wards(id) ON DELETE RESTRICT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_admin_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (zone_id, ward_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zone_wards_one_primary_per_zone
  ON public.zone_wards (zone_id)
  WHERE is_primary = TRUE;

CREATE INDEX IF NOT EXISTS idx_zone_wards_ward_id
  ON public.zone_wards (ward_id);

-- -----------------------------------------------------------------------------
-- 6. Minimal Table Privileges & Forced Row Level Security (RLS)
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.geo_datasets,
  public.geo_states,
  public.geo_lgas,
  public.geo_wards,
  public.zone_wards
FROM PUBLIC, anon, authenticated;

-- Public/anon read-only access to reference geography (zone_wards filtered by RLS)
GRANT SELECT ON TABLE
  public.geo_datasets,
  public.geo_states,
  public.geo_lgas,
  public.geo_wards,
  public.zone_wards
TO anon;

-- Authenticated role privileges (strictly gated by forced RLS policies below)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.geo_datasets,
  public.geo_states,
  public.geo_lgas,
  public.geo_wards
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.zone_wards
TO authenticated;

GRANT ALL ON TABLE
  public.geo_datasets,
  public.geo_states,
  public.geo_lgas,
  public.geo_wards,
  public.zone_wards
TO service_role;

ALTER TABLE public.geo_datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_datasets FORCE ROW LEVEL SECURITY;

ALTER TABLE public.geo_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_states FORCE ROW LEVEL SECURITY;

ALTER TABLE public.geo_lgas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_lgas FORCE ROW LEVEL SECURITY;

ALTER TABLE public.geo_wards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_wards FORCE ROW LEVEL SECURITY;

ALTER TABLE public.zone_wards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zone_wards FORCE ROW LEVEL SECURITY;

-- Reference catalogue SELECT policies (non-PII administrative reference data)
DROP POLICY IF EXISTS "geo_datasets_select_public" ON public.geo_datasets;
CREATE POLICY "geo_datasets_select_public"
  ON public.geo_datasets FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "geo_states_select_public" ON public.geo_states;
CREATE POLICY "geo_states_select_public"
  ON public.geo_states FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "geo_lgas_select_public" ON public.geo_lgas;
CREATE POLICY "geo_lgas_select_public"
  ON public.geo_lgas FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "geo_wards_select_public" ON public.geo_wards;
CREATE POLICY "geo_wards_select_public"
  ON public.geo_wards FOR SELECT
  TO anon, authenticated
  USING (TRUE);

-- Admin-only command-scoped write policies on reference catalogue tables
DROP POLICY IF EXISTS "geo_datasets_admin_insert" ON public.geo_datasets;
CREATE POLICY "geo_datasets_admin_insert"
  ON public.geo_datasets FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_datasets_admin_update" ON public.geo_datasets;
CREATE POLICY "geo_datasets_admin_update"
  ON public.geo_datasets FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_states_admin_insert" ON public.geo_states;
CREATE POLICY "geo_states_admin_insert"
  ON public.geo_states FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_states_admin_update" ON public.geo_states;
CREATE POLICY "geo_states_admin_update"
  ON public.geo_states FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_lgas_admin_insert" ON public.geo_lgas;
CREATE POLICY "geo_lgas_admin_insert"
  ON public.geo_lgas FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_lgas_admin_update" ON public.geo_lgas;
CREATE POLICY "geo_lgas_admin_update"
  ON public.geo_lgas FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "geo_wards_admin_insert" ON public.geo_wards;
CREATE POLICY "geo_wards_admin_insert"
  ON public.geo_wards FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_admin()
    AND imported_by_admin_id = auth.uid()
  );

DROP POLICY IF EXISTS "geo_wards_admin_update" ON public.geo_wards;
CREATE POLICY "geo_wards_admin_update"
  ON public.geo_wards FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (
    public.is_active_admin()
    AND imported_by_admin_id = auth.uid()
  );

-- zone_wards policies: public sees only active zones; admins manage all zone-ward links
DROP POLICY IF EXISTS "zone_wards_select_active_zones" ON public.zone_wards;
CREATE POLICY "zone_wards_select_active_zones"
  ON public.zone_wards FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.zones z
      WHERE z.id = zone_wards.zone_id
        AND z.is_active = TRUE
    )
  );

DROP POLICY IF EXISTS "zone_wards_admin_select" ON public.zone_wards;
CREATE POLICY "zone_wards_admin_select"
  ON public.zone_wards FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS "zone_wards_admin_insert" ON public.zone_wards;
CREATE POLICY "zone_wards_admin_insert"
  ON public.zone_wards FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_admin()
    AND created_by_admin_id = auth.uid()
  );

DROP POLICY IF EXISTS "zone_wards_admin_update" ON public.zone_wards;
CREATE POLICY "zone_wards_admin_update"
  ON public.zone_wards FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS "zone_wards_admin_delete" ON public.zone_wards;
CREATE POLICY "zone_wards_admin_delete"
  ON public.zone_wards FOR DELETE
  TO authenticated
  USING (public.is_active_admin());
