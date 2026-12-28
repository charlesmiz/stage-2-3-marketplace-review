/**
 * BATCH 2A — ADMIN SERVICE ZONE MANAGEMENT REGRESSION TESTS
 *
 * Tests server-side administrator authorization, CSRF checks, GeoJSON Polygon
 * validation, draft creation invariants, activation/deactivation guards,
 * single-pilot conflict enforcement, audit logging, and rider pilot-area integration.
 * Uses in-memory mocked stores only — never mutates live Supabase records.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ZoneRecord } from '../src/types/database';
import { isActiveAdminActor } from '../src/lib/auth/access-control';
import { verifyMutationOrigin } from '../src/lib/auth/csrf';
import {
  INITIAL_PILOT_ZONE_PRESET,
  MAX_POLYGON_VERTICES,
  createAdminZoneWithStore,
  geoJsonPolygonToLatLngVertices,
  latLngVerticesToGeoJsonPolygon,
  listAdminZonesWithStore,
  patchAdminZoneWithStore,
  validateGeoJsonPolygon,
  type AdminZonesQueryClientLike,
  type GeoJsonPolygon,
} from '../src/lib/admin/zones';
import {
  getActivePilotAreasWithClient,
  type PilotZonesReadSupabaseLike,
} from '../src/lib/rider/application';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

// Synthetic test-only square polygon (NOT an approved boundary) in [lng, lat] GeoJSON order
const VALID_TEST_POLYGON: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [4.601, 8.484],
      [4.612, 8.484],
      [4.612, 8.492],
      [4.601, 8.492],
      [4.601, 8.484],
    ],
  ],
};

function createInMemoryZonesStore(initialZones: ZoneRecord[] = []): {
  store: AdminZonesQueryClientLike;
  zones: ZoneRecord[];
  auditLogs: Array<{
    admin_user_id: string;
    action: string;
    target_table: 'zones';
    target_id: string;
    before_state: Record<string, unknown> | null;
    after_state: Record<string, unknown> | null;
    reason: string | null;
  }>;
} {
  const zones: ZoneRecord[] = initialZones.map((z) => ({ ...z }));
  const auditLogs: Array<{
    admin_user_id: string;
    action: string;
    target_table: 'zones';
    target_id: string;
    before_state: Record<string, unknown> | null;
    after_state: Record<string, unknown> | null;
    reason: string | null;
  }> = [];
  let seq = 1;

  const store: AdminZonesQueryClientLike = {
    async listZones() {
      return { data: zones.map((z) => ({ ...z })), error: null };
    },
    async listLandmarkZoneIds() {
      return { data: [], error: null };
    },
    async getZoneById(zoneId: string) {
      const found = zones.find((z) => z.id === zoneId) ?? null;
      return { data: found ? { ...found } : null, error: null };
    },
    async findZoneByCode(code: string) {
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
      if (zones.some((z) => z.code === payload.code)) {
        return {
          data: null,
          error: { code: '23505', message: 'duplicate key value violates unique constraint' },
        };
      }
      const now = '2026-04-02T10:00:00Z';
      const id = `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
      const record: ZoneRecord = {
        id,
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
      zones.push(record);
      return { data: { ...record }, error: null };
    },
    async updateZone(zoneId, payload) {
      const idx = zones.findIndex((z) => z.id === zoneId);
      if (idx === -1) {
        return { data: null, error: { message: 'not found' } };
      }
      const updated: ZoneRecord = {
        ...zones[idx],
        ...payload,
        updated_at: '2026-04-02T10:05:00Z',
      };
      zones[idx] = updated;
      return { data: { ...updated }, error: null };
    },
    async insertAuditLog(entry) {
      auditLogs.push(entry);
      return { error: null };
    },
  };

  return { store, zones, auditLogs };
}

// 1 & 2. Unauthenticated, non-admin, and CSRF boundary enforcement
test('Batch 2A Auth & CSRF: admin zone routes require active admin session, CSRF on mutations, and zero service_role', () => {
  // Authorization helper rejects unauthenticated, customer, rider, anonymous, and suspended admin
  assert.equal(isActiveAdminActor(null), false);
  assert.equal(
    isActiveAdminActor({
      role: 'customer',
      accountStatus: 'active',
      userId: 'cust-1',
      isAnonymous: false,
      riderApprovalStatus: null,
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      role: 'rider',
      accountStatus: 'active',
      userId: 'rider-1',
      isAnonymous: false,
      riderApprovalStatus: 'approved',
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      role: 'admin',
      accountStatus: 'suspended',
      userId: 'admin-1',
      isAnonymous: false,
      riderApprovalStatus: null,
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      role: 'admin',
      accountStatus: 'active',
      userId: 'admin-1',
      isAnonymous: false,
      riderApprovalStatus: null,
    }),
    true
  );

  // CSRF check rejects cross-origin mutations and missing headers
  const crossOriginReq = new Request('https://app.zogbem.test/api/admin/zones', {
    method: 'POST',
    headers: {
      origin: 'https://evil.example',
      host: 'app.zogbem.test',
      'x-requested-with': 'ZOGBEM',
    },
  });
  assert.equal(verifyMutationOrigin(crossOriginReq), false);

  const sameOriginReq = new Request('https://app.zogbem.test/api/admin/zones', {
    method: 'POST',
    headers: {
      origin: 'https://app.zogbem.test',
      host: 'app.zogbem.test',
    },
  });
  assert.equal(verifyMutationOrigin(sameOriginReq), true);

  // Route handlers strictly invoke requireAdminSession(), verifyMutationOrigin(), and never service_role
  const zonesRoute = readProjectFile('src/app/api/admin/zones/route.ts');
  const zoneByIdRoute = readProjectFile('src/app/api/admin/zones/[zoneId]/route.ts');
  const zonesLib = readProjectFile('src/lib/admin/zones.ts');
  const adminPage = readProjectFile('src/app/admin/page.tsx');

  for (const [label, content] of [
    ['api/admin/zones/route.ts', zonesRoute],
    ['api/admin/zones/[zoneId]/route.ts', zoneByIdRoute],
    ['lib/admin/zones.ts', zonesLib],
    ['app/admin/page.tsx', adminPage],
  ] as const) {
    assert.doesNotMatch(
      content,
      /createSupabaseAdminClient|SUPABASE_SERVICE_ROLE_KEY|supabase\/admin/,
      `Forbidden service_role reference in ${label}`
    );
  }

  assert.match(zonesRoute, /requireAdminSession\(\)/);
  assert.match(zonesRoute, /verifyMutationOrigin\(request\)/);
  assert.match(zoneByIdRoute, /requireAdminSession\(\)/);
  assert.match(zoneByIdRoute, /verifyMutationOrigin\(request\)/);
});

// 3. Administrators can retrieve zones with boundaries and active status
test('Batch 2A: administrators retrieve real zones with boundary validation metadata', async () => {
  const { store } = createInMemoryZonesStore([
    {
      id: '11111111-1111-4111-8111-111111111111',
      pilot_area_code: 'tanke-pilot-1',
      code: 'tanke',
      name: 'Tanke Urban Core',
      description: INITIAL_PILOT_ZONE_PRESET.description,
      boundary_geojson: VALID_TEST_POLYGON as unknown as Record<string, unknown>,
      is_active: false,
      created_by_admin_id: 'admin-uuid-1',
      created_at: '2026-04-02T09:00:00Z',
      updated_at: '2026-04-02T09:00:00Z',
    },
  ]);

  const result = await listAdminZonesWithStore(store);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.status, 200);
    assert.equal(result.zones.length, 1);
    assert.equal(result.zones[0].code, 'tanke');
    assert.equal(result.zones[0].pilotAreaCode, 'tanke-pilot-1');
    assert.equal(result.zones[0].isActive, false);
    assert.equal(result.zones[0].hasValidBoundary, true);
    assert.equal(result.zones[0].vertexCount, 4);
    assert.deepEqual(result.zones[0].boundaryGeojson, VALID_TEST_POLYGON);
  }
});

// 4. Zone creation always produces an inactive draft & derives created_by_admin_id from server
test('Batch 2A: POST zone creation always creates inactive draft and derives created_by_admin_id server-side', async () => {
  const { store, auditLogs } = createInMemoryZonesStore();

  const res = await createAdminZoneWithStore(store, 'verified-admin-id', {
    name: INITIAL_PILOT_ZONE_PRESET.name,
    code: INITIAL_PILOT_ZONE_PRESET.code,
    pilotAreaCode: INITIAL_PILOT_ZONE_PRESET.pilotAreaCode,
    description: INITIAL_PILOT_ZONE_PRESET.description,
    // Client attempts to escalate active status and spoof admin ID — server must ignore both
    isActive: true,
    is_active: true,
    created_by_admin_id: 'spoofed-admin-id',
  });

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.status, 201);
    assert.equal(res.zone.isActive, false);
    assert.equal(res.zone.createdByAdminId, 'verified-admin-id');
    assert.equal(res.zone.code, 'tanke');
    assert.equal(res.zone.pilotAreaCode, 'tanke-pilot-1');
    assert.equal(res.zone.hasValidBoundary, false);
  }
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'zone_draft_created');
  assert.equal(auditLogs[0].admin_user_id, 'verified-admin-id');
});

// 5. Duplicate zone codes are rejected
test('Batch 2A: duplicate zone codes are rejected with 409', async () => {
  const { store } = createInMemoryZonesStore();

  const first = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Urban Core',
    code: 'tanke',
    pilotAreaCode: 'tanke-pilot-1',
  });
  assert.equal(first.ok, true);

  const dup = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Duplicate',
    code: 'tanke',
    pilotAreaCode: 'tanke-pilot-1',
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) {
    assert.equal(dup.status, 409);
    assert.equal(dup.code, 'duplicate_zone_code');
  }
});

// 6. Comprehensive GeoJSON Polygon validation & [lng, lat] <-> [lat, lng] conversion
test('Batch 2A: GeoJSON Polygon validation accepts valid polygons and rejects malformed, unclosed, zero-area, out-of-bounds, and self-intersecting polygons', () => {
  const valid = validateGeoJsonPolygon(VALID_TEST_POLYGON);
  assert.equal(valid.ok, true);
  assert.equal(valid.vertexCount, 4);

  // Round-trip conversion between Leaflet [lat, lng] and GeoJSON [lng, lat]
  const latLngVertices = geoJsonPolygonToLatLngVertices(
    VALID_TEST_POLYGON as unknown as Record<string, unknown>
  );
  assert.deepEqual(latLngVertices[0], [8.484, 4.601]);
  const rebuilt = latLngVerticesToGeoJsonPolygon(latLngVertices);
  assert.deepEqual(rebuilt, VALID_TEST_POLYGON);

  // Wrong geometry type
  assert.equal(
    validateGeoJsonPolygon({ type: 'Point', coordinates: [4.6069, 8.4881] }).ok,
    false
  );

  // Fewer than 3 distinct vertices
  assert.equal(
    validateGeoJsonPolygon({
      type: 'Polygon',
      coordinates: [[[4.601, 8.484], [4.612, 8.484], [4.601, 8.484]]],
    }).ok,
    false
  );

  // Unclosed ring
  assert.equal(
    validateGeoJsonPolygon({
      type: 'Polygon',
      coordinates: [
        [
          [4.601, 8.484],
          [4.612, 8.484],
          [4.612, 8.492],
          [4.601, 8.492],
        ],
      ],
    }).ok,
    false
  );

  // Out-of-bounds WGS84 coordinates
  assert.equal(
    validateGeoJsonPolygon({
      type: 'Polygon',
      coordinates: [
        [
          [190, 8.484],
          [4.612, 8.484],
          [4.612, 8.492],
          [190, 8.484],
        ],
      ],
    }).ok,
    false
  );

  // Non-finite coordinate
  assert.equal(
    validateGeoJsonPolygon({
      type: 'Polygon',
      coordinates: [
        [
          [Number.NaN, 8.484],
          [4.612, 8.484],
          [4.612, 8.492],
          [Number.NaN, 8.484],
        ],
      ],
    }).ok,
    false
  );

  // Collinear / zero-area polygon
  assert.equal(
    validateGeoJsonPolygon({
      type: 'Polygon',
      coordinates: [
        [
          [4.601, 8.484],
          [4.605, 8.484],
          [4.610, 8.484],
          [4.601, 8.484],
        ],
      ],
    }).ok,
    false
  );

  // Self-intersecting bowtie polygon
  assert.equal(
    validateGeoJsonPolygon({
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
    }).ok,
    false
  );

  // Exceeds maximum vertex count
  const tooManyRing: Array<[number, number]> = [];
  const count = MAX_POLYGON_VERTICES + 1;
  for (let i = 0; i < count; i += 1) {
    const angle = (2 * Math.PI * i) / count;
    tooManyRing.push([
      Number((4.6069 + 0.01 * Math.cos(angle)).toFixed(6)),
      Number((8.4881 + 0.01 * Math.sin(angle)).toFixed(6)),
    ]);
  }
  tooManyRing.push([tooManyRing[0][0], tooManyRing[0][1]]);
  assert.equal(
    validateGeoJsonPolygon({ type: 'Polygon', coordinates: [tooManyRing] }).ok,
    false
  );
});

// 7 & 8. Activation without confirmation or without valid saved boundary is rejected
test('Batch 2A: activation rejects missing confirmation and rejects missing/invalid saved boundary', async () => {
  const { store } = createInMemoryZonesStore();
  const created = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Urban Core',
    code: 'tanke',
    pilotAreaCode: 'tanke-pilot-1',
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const zoneId = created.zone.id;

  // Missing confirmation flag -> 400
  const noConfirm = await patchAdminZoneWithStore(store, 'admin-1', zoneId, {
    action: 'activate',
    confirmActivation: false,
  });
  assert.equal(noConfirm.ok, false);
  if (!noConfirm.ok) {
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.code, 'activation_confirmation_required');
  }

  // Confirmed, but no saved boundary -> 400
  const noBoundary = await patchAdminZoneWithStore(store, 'admin-1', zoneId, {
    action: 'activate',
    confirmActivation: true,
  });
  assert.equal(noBoundary.ok, false);
  if (!noBoundary.ok) {
    assert.equal(noBoundary.status, 400);
    assert.equal(noBoundary.code, 'invalid_saved_boundary');
  }

  // Attempting to save an invalid GeoJSON boundary -> 400
  const badBoundarySave = await patchAdminZoneWithStore(store, 'admin-1', zoneId, {
    action: 'update',
    boundaryGeojson: { type: 'Polygon', coordinates: [[[4.6, 8.4], [4.7, 8.5]]] },
  });
  assert.equal(badBoundarySave.ok, false);
  if (!badBoundarySave.ok) {
    assert.equal(badBoundarySave.status, 400);
    assert.equal(badBoundarySave.code, 'invalid_boundary_geojson');
  }
});

// 9. Multiple active pilot_area_codes supported; same pilot_area_code allowed; active code locked
test('Batch 2A/2B: multiple distinct active pilot_area_codes are supported while active zone identity remains locked', async () => {
  const { store } = createInMemoryZonesStore();

  const tanke = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Urban Core',
    code: 'tanke',
    pilotAreaCode: 'tanke-pilot-1',
    boundaryGeojson: VALID_TEST_POLYGON,
  });
  assert.equal(tanke.ok, true);
  if (!tanke.ok) return;

  // Activate Tanke Urban Core
  const activated = await patchAdminZoneWithStore(
    store,
    'admin-1',
    tanke.zone.id,
    { action: 'activate', confirmActivation: true }
  );
  assert.equal(activated.ok, true);
  if (activated.ok) {
    assert.equal(activated.zone.isActive, true);
    assert.deepEqual(activated.distinctActivePilotAreas, ['tanke-pilot-1']);
  }

  // Attempting to change code or pilotAreaCode while active -> 409
  const renameCodeWhileActive = await patchAdminZoneWithStore(
    store,
    'admin-1',
    tanke.zone.id,
    { action: 'update', pilotAreaCode: 'other-pilot-2' }
  );
  assert.equal(renameCodeWhileActive.ok, false);
  if (!renameCodeWhileActive.ok) {
    assert.equal(renameCodeWhileActive.status, 409);
    assert.equal(renameCodeWhileActive.code, 'active_zone_identity_locked');
  }

  // Batch 2B: Another zone with a DIFFERENT pilot_area_code CAN be independently activated
  const otherPilot = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Fate Core',
    code: 'fate-core',
    pilotAreaCode: 'fate-pilot-2',
    boundaryGeojson: VALID_TEST_POLYGON,
  });
  assert.equal(otherPilot.ok, true);
  if (!otherPilot.ok) return;

  const multiPilotActivate = await patchAdminZoneWithStore(
    store,
    'admin-1',
    otherPilot.zone.id,
    { action: 'activate', confirmActivation: true }
  );
  assert.equal(multiPilotActivate.ok, true);
  if (multiPilotActivate.ok) {
    assert.equal(multiPilotActivate.zone.isActive, true);
    assert.deepEqual(multiPilotActivate.distinctActivePilotAreas, [
      'fate-pilot-2',
      'tanke-pilot-1',
    ]);
  }

  // Another zone sharing the SAME pilot_area_code ('tanke-pilot-1') CAN also be activated
  const samePilotSubzone = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Pipeline Extension',
    code: 'tanke-pipeline',
    pilotAreaCode: 'tanke-pilot-1',
    boundaryGeojson: VALID_TEST_POLYGON,
  });
  assert.equal(samePilotSubzone.ok, true);
  if (!samePilotSubzone.ok) return;

  const samePilotActivate = await patchAdminZoneWithStore(
    store,
    'admin-1',
    samePilotSubzone.zone.id,
    { action: 'activate', confirmActivation: true }
  );
  assert.equal(samePilotActivate.ok, true);
});

// 10. Deactivation updates zone, audits action, and reports remaining active count
test('Batch 2A: deliberate deactivation updates zone to inactive and reports remaining active count', async () => {
  const { store, auditLogs } = createInMemoryZonesStore();

  const tanke = await createAdminZoneWithStore(store, 'admin-1', {
    name: 'Tanke Urban Core',
    code: 'tanke',
    pilotAreaCode: 'tanke-pilot-1',
    boundaryGeojson: VALID_TEST_POLYGON,
  });
  assert.equal(tanke.ok, true);
  if (!tanke.ok) return;

  await patchAdminZoneWithStore(store, 'admin-1', tanke.zone.id, {
    action: 'activate',
    confirmActivation: true,
  });

  // Deactivation without confirmation -> 400
  const unconfirmed = await patchAdminZoneWithStore(
    store,
    'admin-1',
    tanke.zone.id,
    { action: 'deactivate', confirmDeactivation: false }
  );
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) {
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.code, 'deactivation_confirmation_required');
  }

  // Confirmed deactivation -> 200, isActive = false, remainingActiveZonesCount = 0
  const deactivated = await patchAdminZoneWithStore(
    store,
    'admin-1',
    tanke.zone.id,
    { action: 'deactivate', confirmDeactivation: true }
  );
  assert.equal(deactivated.ok, true);
  if (deactivated.ok) {
    assert.equal(deactivated.zone.isActive, false);
    assert.equal(deactivated.remainingActiveZonesCount, 0);
  }

  assert.ok(auditLogs.some((entry) => entry.action === 'zone_deactivated'));
});

// 11. Rider pilot-area lookup reflects active zones only (tanke-pilot-1 auto-selected when active)
test('Batch 2A: rider pilot-area lookup returns tanke-pilot-1 only when active and unavailable when deactivated', async () => {
  const createZoneReadMock = (
    zones: Array<{ pilot_area_code: string; is_active: boolean }>
  ): PilotZonesReadSupabaseLike => ({
    from(table: string) {
      assert.equal(table, 'zones');
      return {
        select(columns: string) {
          assert.equal(columns, 'pilot_area_code');
          return {
            async eq(column: string, value: boolean) {
              assert.equal(column, 'is_active');
              return {
                data: zones
                  .filter((z) => z.is_active === value)
                  .map((z) => ({ pilot_area_code: z.pilot_area_code })),
                error: null,
              };
            },
          };
        },
      };
    },
  });

  // Inactive Tanke draft + inactive BATCH15C_TEST -> unavailable
  const beforeActivation = await getActivePilotAreasWithClient(
    createZoneReadMock([
      { pilot_area_code: 'BATCH15C_TEST', is_active: false },
      { pilot_area_code: 'tanke-pilot-1', is_active: false },
    ])
  );
  assert.deepEqual(beforeActivation, {
    activePilotAreas: [],
    status: 'unavailable',
    autoSelectedCode: null,
  });

  // Activated Tanke Urban Core (even if two zones share tanke-pilot-1) -> single auto-selected pilot area
  const afterActivation = await getActivePilotAreasWithClient(
    createZoneReadMock([
      { pilot_area_code: 'BATCH15C_TEST', is_active: false },
      { pilot_area_code: 'tanke-pilot-1', is_active: true },
      { pilot_area_code: 'tanke-pilot-1', is_active: true },
    ])
  );
  assert.deepEqual(afterActivation, {
    activePilotAreas: ['tanke-pilot-1'],
    status: 'single',
    autoSelectedCode: 'tanke-pilot-1',
  });
});
