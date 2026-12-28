/**
 * BATCH 2B — GEOGRAPHIC CATALOGUE & HIERARCHICAL SERVICE ZONES TESTS
 *
 * Verifies:
 *  - Nigeria -> State -> LGA -> Electoral/Operational Ward hierarchy & filtering
 *  - GRID3 GeoJSON preview validation, invalid geometry/duplicate rejection, idempotent commit
 *  - Option A (ward boundary -> inactive draft), Option B (custom neighbourhood), Option C (centre & radius)
 *  - Wards NEVER automatically activate as operational ZOGBEM service zones
 *  - Independent activation/deactivation of multiple zones within the same ward
 *  - Multi-ward service zone associations & multiple active pilot_area_code support
 *  - Operational point-in-active-zone geofencing ignoring inactive zones & reference wards
 *  - Tanke Urban Core preservation, zero hardcoded Fate->Akanbi IV, Migration 0012 RLS, and first-admin docs
 *
 * Uses strictly synthetic in-memory fixtures — never touches live Supabase data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GeoDatasetRecord,
  GeoLgaRecord,
  GeoStateRecord,
  GeoWardRecord,
  ZoneRecord,
} from '../src/types/database';
import {
  GRID3_WARDS_V4_DATASET_DEFAULTS,
  createCirclePolygonFromCenterAndRadius,
  extractPrimaryPolygonFromWardGeometry,
  importGeographyCatalogueWithStore,
  listGeographyCatalogueWithStore,
  parseAndValidateWardFeatureCollection,
  validateReferenceWardGeometry,
  type AdminGeographyStoreLike,
  type GeoJsonMultiPolygon,
} from '../src/lib/admin/geography';
import {
  INITIAL_PILOT_ZONE_PRESET,
  createAdminZoneWithStore,
  findMatchingActiveZonesForPoint,
  isPointInsideGeoJsonPolygon,
  listAdminZonesWithStore,
  patchAdminZoneWithStore,
  validateGeoJsonPolygon,
  type AdminZonesQueryClientLike,
  type GeoJsonPolygon,
  type ZoneWardAssociation,
} from '../src/lib/admin/zones';
import {
  getActivePilotAreasWithClient,
  type PilotZonesReadSupabaseLike,
} from '../src/lib/rider/application';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

// Synthetic test-only square polygons (NOT official boundaries)
const SYNTHETIC_WARD_A_POLY: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [4.590, 8.475],
      [4.620, 8.475],
      [4.620, 8.505],
      [4.590, 8.505],
      [4.590, 8.475],
    ],
  ],
};

const SYNTHETIC_WARD_B_MULTIPOLY: GeoJsonMultiPolygon = {
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [4.540, 8.490],
        [4.550, 8.490],
        [4.550, 8.500],
        [4.540, 8.500],
        [4.540, 8.490],
      ],
    ],
    [
      [
        [4.555, 8.490],
        [4.585, 8.490],
        [4.585, 8.520],
        [4.555, 8.520],
        [4.555, 8.490],
      ],
    ],
  ],
};

const SYNTHETIC_SUBZONE_1: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [4.595, 8.480],
      [4.605, 8.480],
      [4.605, 8.490],
      [4.595, 8.490],
      [4.595, 8.480],
    ],
  ],
};

const SYNTHETIC_SUBZONE_2: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [4.608, 8.492],
      [4.618, 8.492],
      [4.618, 8.502],
      [4.608, 8.502],
      [4.608, 8.492],
    ],
  ],
};

const SYNTHETIC_GEOJSON_FC = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        statecode: 'KW',
        statename: 'Test State Alpha',
        lgacode: 'KW001',
        lganame: 'Test LGA South',
        wardcode: 'KW00101',
        wardname: 'Test Ward One',
        inec_ward_code: 'INEC-01',
        globalid: 'gid-1',
      },
      geometry: SYNTHETIC_WARD_A_POLY,
    },
    {
      type: 'Feature',
      properties: {
        statecode: 'KW',
        statename: 'Test State Alpha',
        lgacode: 'KW002',
        lganame: 'Test LGA East',
        wardcode: 'KW00201',
        wardname: 'Test Ward Two',
        globalid: 'gid-2',
      },
      geometry: SYNTHETIC_WARD_B_MULTIPOLY,
    },
  ],
};

function createInMemoryGeographyStore() {
  const datasets: GeoDatasetRecord[] = [];
  const states: GeoStateRecord[] = [];
  const lgas: GeoLgaRecord[] = [];
  const wards: GeoWardRecord[] = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  let seq = 1;
  const nextUuid = () =>
    `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  const store: AdminGeographyStoreLike = {
    async listDatasets() {
      return { data: datasets.map((d) => ({ ...d })), error: null };
    },
    async listStates() {
      return { data: states.map((s) => ({ ...s })), error: null };
    },
    async listLgas(stateId?: string) {
      return {
        data: lgas
          .filter((l) => !stateId || l.state_id === stateId)
          .map((l) => ({ ...l })),
        error: null,
      };
    },
    async listWards(filters) {
      let rows = wards.map((w) => ({ ...w }));
      if (filters?.lgaId) {
        rows = rows.filter((w) => w.lga_id === filters.lgaId);
      }
      if (filters?.search) {
        const needle = filters.search.trim().toLowerCase();
        rows = rows.filter(
          (w) =>
            w.name.toLowerCase().includes(needle) ||
            w.ward_code.toLowerCase().includes(needle)
        );
      }
      return { data: rows, error: null };
    },
    async upsertDataset(payload) {
      const now = '2026-04-02T12:00:00Z';
      const existingIdx = datasets.findIndex(
        (d) => d.dataset_key === payload.dataset_key
      );
      if (existingIdx >= 0) {
        const updated: GeoDatasetRecord = {
          ...datasets[existingIdx],
          ...payload,
          updated_at: now,
        };
        datasets[existingIdx] = updated;
        return { data: { ...updated }, error: null };
      }
      const created: GeoDatasetRecord = {
        id: nextUuid(),
        ...payload,
        created_at: now,
        updated_at: now,
      };
      datasets.push(created);
      return { data: { ...created }, error: null };
    },
    async listStateCodes() {
      return {
        data: states.map((s) => ({ id: s.id, state_code: s.state_code })),
        error: null,
      };
    },
    async upsertStates(rows) {
      const now = '2026-04-02T12:00:00Z';
      const results: GeoStateRecord[] = [];
      for (const row of rows) {
        const idx = states.findIndex((s) => s.state_code === row.state_code);
        if (idx >= 0) {
          states[idx] = { ...states[idx], ...row, updated_at: now };
          results.push({ ...states[idx] });
        } else {
          const created: GeoStateRecord = {
            id: nextUuid(),
            ...row,
            created_at: now,
            updated_at: now,
          };
          states.push(created);
          results.push({ ...created });
        }
      }
      return { data: results, error: null };
    },
    async listLgaCodes() {
      return {
        data: lgas.map((l) => ({ id: l.id, lga_code: l.lga_code })),
        error: null,
      };
    },
    async upsertLgas(rows) {
      const now = '2026-04-02T12:00:00Z';
      const results: GeoLgaRecord[] = [];
      for (const row of rows) {
        const idx = lgas.findIndex((l) => l.lga_code === row.lga_code);
        if (idx >= 0) {
          lgas[idx] = { ...lgas[idx], ...row, updated_at: now };
          results.push({ ...lgas[idx] });
        } else {
          const created: GeoLgaRecord = {
            id: nextUuid(),
            ...row,
            created_at: now,
            updated_at: now,
          };
          lgas.push(created);
          results.push({ ...created });
        }
      }
      return { data: results, error: null };
    },
    async listWardCodes() {
      return {
        data: wards.map((w) => ({ id: w.id, ward_code: w.ward_code })),
        error: null,
      };
    },
    async upsertWards(rows) {
      const now = '2026-04-02T12:00:00Z';
      const results: GeoWardRecord[] = [];
      for (const row of rows) {
        const idx = wards.findIndex((w) => w.ward_code === row.ward_code);
        if (idx >= 0) {
          wards[idx] = {
            ...wards[idx],
            ...row,
            boundary_geojson: row.boundary_geojson as unknown as Record<
              string,
              unknown
            >,
            updated_at: now,
          };
          results.push({ ...wards[idx] });
        } else {
          const created: GeoWardRecord = {
            id: nextUuid(),
            ...row,
            boundary_geojson: row.boundary_geojson as unknown as Record<
              string,
              unknown
            >,
            created_at: now,
            updated_at: now,
          };
          wards.push(created);
          results.push({ ...created });
        }
      }
      return { data: results, error: null };
    },
    async insertAuditLog(entry) {
      auditLogs.push(entry);
      return { error: null };
    },
  };

  return { store, datasets, states, lgas, wards, auditLogs };
}

function createInMemoryZonesWithWardsStore(wards: GeoWardRecord[]) {
  const zones: ZoneRecord[] = [];
  const zoneWardMap = new Map<string, ZoneWardAssociation[]>();
  const auditLogs: Array<Record<string, unknown>> = [];
  let seq = 1;

  const store: AdminZonesQueryClientLike = {
    async listZones() {
      return { data: zones.map((z) => ({ ...z })), error: null };
    },
    async listLandmarkZoneIds() {
      return { data: [], error: null };
    },
    async listZoneWardLinks() {
      const flat: Array<{ zoneId: string; ward: ZoneWardAssociation }> = [];
      for (const [zoneId, list] of zoneWardMap.entries()) {
        for (const w of list) {
          flat.push({ zoneId, ward: { ...w } });
        }
      }
      return { data: flat, error: null };
    },
    async replaceZoneWardLinks({ zoneId, wardIds, primaryWardId }) {
      const uniqueIds = Array.from(new Set(wardIds));
      const resolvedPrimary =
        primaryWardId && uniqueIds.includes(primaryWardId)
          ? primaryWardId
          : uniqueIds[0] ?? null;
      const associations: ZoneWardAssociation[] = [];
      for (const id of uniqueIds) {
        const w = wards.find((item) => item.id === id);
        if (!w) {
          return { data: null, error: { message: 'Unknown ward_id' } };
        }
        associations.push({
          wardId: w.id,
          wardCode: w.ward_code,
          wardName: w.name,
          lgaId: w.lga_id,
          lgaName: 'Test LGA',
          stateId: null,
          stateName: 'Test State Alpha',
          isPrimary: w.id === resolvedPrimary,
        });
      }
      zoneWardMap.set(zoneId, associations);
      return { data: associations, error: null };
    },
    async getZoneById(zoneId) {
      const found = zones.find((z) => z.id === zoneId) ?? null;
      return { data: found ? { ...found } : null, error: null };
    },
    async findZoneByCode(code) {
      const found = zones.find((z) => z.code === code) ?? null;
      return { data: found ? { id: found.id } : null, error: null };
    },
    async listActiveZones() {
      return {
        data: zones
          .filter((z) => z.is_active)
          .map((z) => ({
            id: z.id,
            code: z.code,
            pilot_area_code: z.pilot_area_code,
          })),
        error: null,
      };
    },
    async insertZone(payload) {
      const now = '2026-04-02T12:00:00Z';
      const created: ZoneRecord = {
        id: `10000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
        pilot_area_code: payload.pilot_area_code,
        code: payload.code,
        name: payload.name,
        description: payload.description,
        boundary_geojson: payload.boundary_geojson
          ? (payload.boundary_geojson as unknown as Record<string, unknown>)
          : null,
        is_active: payload.is_active,
        created_by_admin_id: payload.created_by_admin_id,
        created_at: now,
        updated_at: now,
      };
      zones.push(created);
      return { data: { ...created }, error: null };
    },
    async updateZone(zoneId, payload) {
      const idx = zones.findIndex((z) => z.id === zoneId);
      if (idx === -1) return { data: null, error: { message: 'not found' } };
      zones[idx] = { ...zones[idx], ...payload };
      return { data: { ...zones[idx] }, error: null };
    },
    async insertAuditLog(entry) {
      auditLogs.push(entry);
      return { error: null };
    },
  };

  return { store, zones, auditLogs };
}

// 1. GeoJSON preview validation, invalid geometry rejection, and duplicate ward_code detection
test('Batch 2B Import Validation: parses GRID3 FeatureCollection, rejects invalid geometry and duplicate ward codes', () => {
  const validPreview = parseAndValidateWardFeatureCollection(SYNTHETIC_GEOJSON_FC);
  assert.equal(validPreview.valid, true);
  assert.equal(validPreview.states.length, 1);
  assert.equal(validPreview.lgas.length, 2);
  assert.equal(validPreview.wards.length, 2);
  assert.equal(validPreview.invalidFeatureCount, 0);
  assert.deepEqual(validPreview.duplicateWardCodes, []);

  // Duplicate wardcode + self-intersecting bowtie geometry -> rejected
  const brokenFc = {
    type: 'FeatureCollection',
    features: [
      SYNTHETIC_GEOJSON_FC.features[0],
      {
        ...SYNTHETIC_GEOJSON_FC.features[0],
        properties: {
          ...SYNTHETIC_GEOJSON_FC.features[0].properties,
          wardname: 'Duplicate Ward',
        },
      },
      {
        type: 'Feature',
        properties: {
          statecode: 'KW',
          statename: 'Test State Alpha',
          lgacode: 'KW001',
          lganame: 'Test LGA South',
          wardcode: 'KW00199',
          wardname: 'Bowtie Ward',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [4.601, 8.484],
              [4.612, 8.492],
              [4.612, 8.484],
              [4.601, 8.492],
              [4.601, 8.484],
            ],
          ],
        },
      },
    ],
  };

  const brokenPreview = parseAndValidateWardFeatureCollection(brokenFc);
  assert.equal(brokenPreview.valid, false);
  assert.deepEqual(brokenPreview.duplicateWardCodes, ['KW00101']);
  assert.equal(brokenPreview.errors.length, 2);

  // Non-polygon geometry rejected
  assert.equal(
    validateReferenceWardGeometry({ type: 'LineString', coordinates: [[4.5, 8.4], [4.6, 8.5]] }).ok,
    false
  );
});

// 2. Preview writes zero DB rows; commit requires confirmImport and is duplicate-safe & idempotent on re-import
test('Batch 2B Import Workflow: preview writes nothing, commit requires confirmation, and re-import is idempotent without touching service zones', async () => {
  const { store, states, lgas, wards, auditLogs } = createInMemoryGeographyStore();

  // Preview mode -> zero writes
  const previewRes = await importGeographyCatalogueWithStore(store, 'admin-1', {
    mode: 'preview',
    geojson: SYNTHETIC_GEOJSON_FC,
  });
  assert.equal(previewRes.ok, true);
  assert.equal(states.length, 0);
  assert.equal(lgas.length, 0);
  assert.equal(wards.length, 0);
  assert.equal(auditLogs.length, 0);

  // Commit without confirmation -> 400
  const unconfirmed = await importGeographyCatalogueWithStore(store, 'admin-1', {
    mode: 'commit',
    confirmImport: false,
    geojson: SYNTHETIC_GEOJSON_FC,
  });
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) {
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.code, 'import_confirmation_required');
  }

  // First confirmed commit -> creates 1 state, 2 LGAs, 2 wards + audit log
  const firstCommit = await importGeographyCatalogueWithStore(store, 'admin-1', {
    mode: 'commit',
    confirmImport: true,
    dataset: { ...GRID3_WARDS_V4_DATASET_DEFAULTS },
    geojson: SYNTHETIC_GEOJSON_FC,
  });
  assert.equal(firstCommit.ok, true);
  if (firstCommit.ok && firstCommit.commitResult) {
    assert.equal(firstCommit.commitResult.statesCreated, 1);
    assert.equal(firstCommit.commitResult.lgasCreated, 2);
    assert.equal(firstCommit.commitResult.wardsCreated, 2);
    assert.equal(firstCommit.commitResult.wardsUpdated, 0);
  }
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'geography_reference_imported');

  // Re-importing same file -> 0 created, all updated, zero duplicate rows
  const secondCommit = await importGeographyCatalogueWithStore(store, 'admin-1', {
    mode: 'commit',
    confirmImport: true,
    dataset: { ...GRID3_WARDS_V4_DATASET_DEFAULTS },
    geojson: SYNTHETIC_GEOJSON_FC,
  });
  assert.equal(secondCommit.ok, true);
  if (secondCommit.ok && secondCommit.commitResult) {
    assert.equal(secondCommit.commitResult.statesCreated, 0);
    assert.equal(secondCommit.commitResult.statesUpdated, 1);
    assert.equal(secondCommit.commitResult.lgasCreated, 0);
    assert.equal(secondCommit.commitResult.lgasUpdated, 2);
    assert.equal(secondCommit.commitResult.wardsCreated, 0);
    assert.equal(secondCommit.commitResult.wardsUpdated, 2);
  }
  assert.equal(states.length, 1);
  assert.equal(lgas.length, 2);
  assert.equal(wards.length, 2);

  // Hierarchical listing & filtering by stateId, lgaId, and ward search
  const byState = await listGeographyCatalogueWithStore(store, {
    stateId: states[0].id,
  });
  assert.equal(byState.ok, true);
  if (byState.ok) {
    assert.equal(byState.migrationReady, true);
    assert.equal(byState.lgas.length, 2);
    assert.equal(byState.wards.length, 2);
  }

  const southLga = lgas.find((l) => l.lga_code === 'KW001');
  assert.ok(southLga);
  const byLga = await listGeographyCatalogueWithStore(store, {
    stateId: states[0].id,
    lgaId: southLga.id,
  });
  assert.equal(byLga.ok, true);
  if (byLga.ok) {
    assert.equal(byLga.wards.length, 1);
    assert.equal(byLga.wards[0].wardCode, 'KW00101');
  }

  const bySearch = await listGeographyCatalogueWithStore(store, {
    search: 'Ward Two',
  });
  assert.equal(bySearch.ok, true);
  if (bySearch.ok) {
    assert.equal(bySearch.wards.length, 1);
    assert.equal(bySearch.wards[0].wardCode, 'KW00201');
  }
});

// 3. Graceful degradation when Migration 0012 tables do not yet exist in Supabase
test('Batch 2B Resilience: listGeographyCatalogueWithStore degrades gracefully with migrationReady: false when tables do not yet exist', async () => {
  const base = createInMemoryGeographyStore().store;
  const preMigrationStore: AdminGeographyStoreLike = {
    ...base,
    async listDatasets() {
      return { data: null, error: { code: '42P01', message: 'relation "public.geo_datasets" does not exist' } };
    },
  };

  const res = await listGeographyCatalogueWithStore(preMigrationStore);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.migrationReady, false);
    assert.deepEqual(res.wards, []);
  }
});

// 4. Option A (ward boundary -> inactive draft polygon, including MultiPolygon largest-ring selection & >200-vertex simplification)
test('Batch 2B Option A: extracting primary polygon from Polygon, MultiPolygon, and high-vertex wards produces valid GeoJSON Polygon', () => {
  // MultiPolygon selects largest ring
  const multiExtracted = extractPrimaryPolygonFromWardGeometry(
    SYNTHETIC_WARD_B_MULTIPOLY
  );
  assert.equal(multiExtracted.ok, true);
  assert.equal(multiExtracted.wasMultiPolygon, true);
  assert.ok(multiExtracted.polygon);
  // Larger ring starts at lng 4.555
  assert.equal(multiExtracted.polygon?.coordinates[0][0][0], 4.555);

  // High-vertex ward ring (320 points) simplifies cleanly to <= 200 vertices while staying valid
  const denseRing: Array<[number, number]> = [];
  for (let i = 0; i < 320; i += 1) {
    const theta = (2 * Math.PI * i) / 320;
    denseRing.push([
      Number((4.6 + 0.02 * Math.cos(theta)).toFixed(6)),
      Number((8.48 + 0.02 * Math.sin(theta)).toFixed(6)),
    ]);
  }
  denseRing.push([denseRing[0][0], denseRing[0][1]]);

  const simplified = extractPrimaryPolygonFromWardGeometry({
    type: 'Polygon',
    coordinates: [denseRing],
  });
  assert.equal(simplified.ok, true);
  assert.equal(simplified.wasSimplified, true);
  assert.equal(simplified.originalVertexCount, 320);
  assert.ok(simplified.polygon);
  assert.equal(validateGeoJsonPolygon(simplified.polygon).ok, true);
});

// 5. Option C: Centre & Radius generates valid closed non-self-intersecting GeoJSON Polygon and rejects invalid inputs
test('Batch 2B Option C: createCirclePolygonFromCenterAndRadius generates valid polygons and rejects out-of-range radii', () => {
  const circle = createCirclePolygonFromCenterAndRadius({
    centerLat: 8.4881,
    centerLng: 4.6069,
    radiusMeters: 1200,
  });
  assert.equal(circle.ok, true);
  assert.ok(circle.polygon);
  assert.equal(validateGeoJsonPolygon(circle.polygon).ok, true);
  // Center must be inside the generated circle polygon
  assert.equal(isPointInsideGeoJsonPolygon(8.4881, 4.6069, circle.polygon), true);
  // Faraway point must be outside
  assert.equal(isPointInsideGeoJsonPolygon(8.55, 4.6069, circle.polygon), false);

  // Invalid radius too small / too large / NaN
  assert.equal(
    createCirclePolygonFromCenterAndRadius({
      centerLat: 8.4881,
      centerLng: 4.6069,
      radiusMeters: 50,
    }).ok,
    false
  );
  assert.equal(
    createCirclePolygonFromCenterAndRadius({
      centerLat: 8.4881,
      centerLng: 4.6069,
      radiusMeters: 50000,
    }).ok,
    false
  );
  assert.equal(
    createCirclePolygonFromCenterAndRadius({
      centerLat: Number.NaN,
      centerLng: 4.6069,
      radiusMeters: 1000,
    }).ok,
    false
  );
});

// 6. Independent activation within same ward, multi-ward zones, multiple active pilot areas, and point-in-active-zone geofencing
test('Batch 2B Operational Isolation: multiple zones in same ward activate/deactivate independently, multi-ward linking works, and geofencing matches active zones only', async () => {
  const geo = createInMemoryGeographyStore();
  await importGeographyCatalogueWithStore(geo.store, 'admin-1', {
    mode: 'commit',
    confirmImport: true,
    geojson: SYNTHETIC_GEOJSON_FC,
  });
  const wardA = geo.wards[0];
  const wardB = geo.wards[1];

  const { store: zonesStore } = createInMemoryZonesWithWardsStore(geo.wards);

  // Create two independent service zones inside Ward A (both start inactive!)
  const zoneOne = await createAdminZoneWithStore(zonesStore, 'admin-1', {
    name: 'Neighbourhood One',
    code: 'hood-1',
    pilotAreaCode: 'tanke-pilot-1',
    boundaryGeojson: SYNTHETIC_SUBZONE_1,
    wardIds: [wardA.id],
    primaryWardId: wardA.id,
  });
  assert.equal(zoneOne.ok, true);
  if (!zoneOne.ok) return;
  assert.equal(zoneOne.zone.isActive, false);
  assert.equal(zoneOne.zone.wardLinks.length, 1);
  assert.equal(zoneOne.zone.wardLinks[0].wardId, wardA.id);
  assert.equal(zoneOne.zone.wardLinks[0].isPrimary, true);

  const zoneTwo = await createAdminZoneWithStore(zonesStore, 'admin-1', {
    name: 'Neighbourhood Two (Cross-Ward)',
    code: 'hood-2',
    pilotAreaCode: 'fate-pilot-2',
    boundaryGeojson: SYNTHETIC_SUBZONE_2,
    wardIds: [wardA.id, wardB.id],
    primaryWardId: wardA.id,
  });
  assert.equal(zoneTwo.ok, true);
  if (!zoneTwo.ok) return;
  assert.equal(zoneTwo.zone.isActive, false);
  assert.equal(zoneTwo.zone.wardLinks.length, 2);

  // Activate ONLY zoneOne -> zoneTwo MUST remain inactive!
  const actOne = await patchAdminZoneWithStore(zonesStore, 'admin-1', zoneOne.zone.id, {
    action: 'activate',
    confirmActivation: true,
  });
  assert.equal(actOne.ok, true);

  const afterActOne = await listAdminZonesWithStore(zonesStore);
  assert.equal(afterActOne.ok, true);
  if (!afterActOne.ok) return;

  // Point inside zoneOne (active) -> matches zoneOne ONLY
  const insideOne = findMatchingActiveZonesForPoint(8.485, 4.6, afterActOne.zones);
  assert.deepEqual(
    insideOne.map((z) => z.code),
    ['hood-1']
  );

  // Point inside zoneTwo (inactive draft) AND inside Ward A -> matches ZERO active zones!
  const insideInactiveTwo = findMatchingActiveZonesForPoint(8.497, 4.613, afterActOne.zones);
  assert.deepEqual(insideInactiveTwo, []);

  // Point inside Ward A but outside both service zones -> matches ZERO active zones!
  const insideWardOnly = findMatchingActiveZonesForPoint(8.477, 4.592, afterActOne.zones);
  assert.deepEqual(insideWardOnly, []);

  // Now activate zoneTwo (different pilot_area_code!) -> BOTH active simultaneously
  const actTwo = await patchAdminZoneWithStore(zonesStore, 'admin-1', zoneTwo.zone.id, {
    action: 'activate',
    confirmActivation: true,
  });
  assert.equal(actTwo.ok, true);
  if (actTwo.ok) {
    assert.deepEqual(actTwo.distinctActivePilotAreas, [
      'fate-pilot-2',
      'tanke-pilot-1',
    ]);
  }

  // Deactivate zoneOne -> zoneTwo stays active and unaffected!
  const deactOne = await patchAdminZoneWithStore(zonesStore, 'admin-1', zoneOne.zone.id, {
    action: 'deactivate',
    confirmDeactivation: true,
  });
  assert.equal(deactOne.ok, true);
  if (deactOne.ok) {
    assert.equal(deactOne.remainingActiveZonesCount, 1);
  }

  const afterDeactOne = await listAdminZonesWithStore(zonesStore);
  assert.equal(afterDeactOne.ok, true);
  if (afterDeactOne.ok) {
    assert.deepEqual(
      findMatchingActiveZonesForPoint(8.485, 4.6, afterDeactOne.zones),
      []
    );
    assert.deepEqual(
      findMatchingActiveZonesForPoint(8.497, 4.613, afterDeactOne.zones).map((z) => z.code),
      ['hood-2']
    );
  }
});

// 7. Rider pilot-area lookup reflects multiple active pilot_area_codes cleanly
test('Batch 2B Rider Registration: multiple active pilot_area_codes switch /api/pilot-areas into explicit multiple selection mode', async () => {
  const mockSupabase: PilotZonesReadSupabaseLike = {
    from() {
      return {
        select() {
          return {
            async eq(_col: string, val: boolean) {
              const rows = [
                { pilot_area_code: 'tanke-pilot-1', is_active: true },
                { pilot_area_code: 'fate-pilot-2', is_active: true },
                { pilot_area_code: 'inactive-draft-3', is_active: false },
              ];
              return {
                data: rows
                  .filter((r) => r.is_active === val)
                  .map((r) => ({ pilot_area_code: r.pilot_area_code })),
                error: null,
              };
            },
          };
        },
      };
    },
  };

  const result = await getActivePilotAreasWithClient(mockSupabase);
  assert.deepEqual(result, {
    activePilotAreas: ['fate-pilot-2', 'tanke-pilot-1'],
    status: 'multiple',
    autoSelectedCode: null,
  });
});

// 8. Static security, Tanke preservation, zero fabricated geography, Migration 0012 RLS, and first-admin setup checks
test('Batch 2B Governance & Security: Tanke preset preserved, zero hardcoded Fate->Akanbi IV, zero service_role, Migration 0012 forced RLS, and first-admin setup docs present', () => {
  // Tanke Urban Core authoritative preset intact (viewport only, zero hardcoded vertices)
  assert.equal(INITIAL_PILOT_ZONE_PRESET.name, 'Tanke Urban Core');
  assert.equal(INITIAL_PILOT_ZONE_PRESET.code, 'tanke');
  assert.equal(INITIAL_PILOT_ZONE_PRESET.pilotAreaCode, 'tanke-pilot-1');
  assert.deepEqual(INITIAL_PILOT_ZONE_PRESET.viewportCenter, [8.4881, 4.6069]);

  // Geography endpoints enforce requireAdminSession, CSRF on mutations, and NEVER service_role
  const geoRoute = readProjectFile('src/app/api/admin/geography/route.ts');
  const importRoute = readProjectFile('src/app/api/admin/geography/import/route.ts');
  const geoLib = readProjectFile('src/lib/admin/geography.ts');
  const geoUi = readProjectFile('src/components/admin/AdminGeographySections.tsx');

  for (const [label, src] of [
    ['api/admin/geography/route.ts', geoRoute],
    ['api/admin/geography/import/route.ts', importRoute],
    ['lib/admin/geography.ts', geoLib],
  ] as const) {
    assert.doesNotMatch(
      src,
      /createSupabaseAdminClient|SUPABASE_SERVICE_ROLE_KEY|supabase\/admin/,
      `Forbidden service_role usage in ${label}`
    );
  }
  assert.match(geoRoute, /requireAdminSession\(\)/);
  assert.match(importRoute, /requireAdminSession\(\)/);
  assert.match(importRoute, /verifyMutationOrigin\(request\)/);

  // Zero hardcoded Fate -> Akanbi IV mapping anywhere in Batch 2B geography logic/UI
  assert.doesNotMatch(geoLib, /akanbi\s*iv/i);
  assert.doesNotMatch(geoUi, /akanbi\s*iv/i);

  // Migration 0012 RLS, REVOKE ALL, admin write gating, and NO is_active column on geo_wards
  const migration0012 = readProjectFile(
    'supabase/migrations/0012_geographic_catalogue_and_zone_ward_links.sql'
  );
  for (const table of [
    'public.geo_datasets',
    'public.geo_states',
    'public.geo_lgas',
    'public.geo_wards',
    'public.zone_wards',
  ]) {
    assert.match(
      migration0012,
      new RegExp(`ALTER TABLE ${table.replace('.', '\\.')} ENABLE ROW LEVEL SECURITY;`)
    );
    assert.match(
      migration0012,
      new RegExp(`ALTER TABLE ${table.replace('.', '\\.')} FORCE ROW LEVEL SECURITY;`)
    );
  }
  assert.match(migration0012, /REVOKE ALL ON TABLE/);
  assert.match(migration0012, /public\.is_active_admin\(\)/);
  assert.match(migration0012, /z\.is_active\s*=\s*TRUE/);

  // Extract CREATE TABLE public.geo_wards block and verify it carries NO is_active flag
  const wardsTableMatch = migration0012.match(
    /CREATE TABLE IF NOT EXISTS public\.geo_wards\s*\([\s\S]*?\);/
  );
  assert.ok(wardsTableMatch, 'geo_wards table DDL missing');
  assert.doesNotMatch(wardsTableMatch[0], /\bis_active\b/i);

  // First-admin bootstrap guide and manual SQL script exist with explicit placeholders
  const setupDoc = readProjectFile('docs/ADMIN_FIRST_TIME_SETUP.md');
  const bootstrapSql = readProjectFile('supabase/manual/bootstrap_first_admin.sql');
  assert.match(setupDoc, /bootstrap_first_admin\.sql/);
  assert.match(bootstrapSql, /REPLACE_WITH_ADMIN_EMAIL/);
  assert.match(bootstrapSql, /REPLACE_WITH_ADMIN_FULL_NAME/);
  assert.match(bootstrapSql, /first_admin_bootstrapped/);
});
