import type { SupabaseClient } from '@supabase/supabase-js';
import type { LandmarkRecord, ZoneRecord } from '@/types/database';
import { isPointInGeoJsonPolygon, isValidCoordinatePair } from '@/lib/marketplace/geo';
import type { AdminLandmarkRow } from '@/components/admin/types';

export function slugifyLandmarkName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
}

export async function listAdminLandmarksWithClient(
  supabase: SupabaseClient
): Promise<
  | { ok: true; landmarks: AdminLandmarkRow[] }
  | { ok: false; status: number; error: string }
> {
  const [landmarksRes, zonesRes] = await Promise.all([
    supabase
      .from('landmarks')
      .select('*')
      .order('updated_at', { ascending: false }),
    supabase.from('zones').select('id, name, code, pilot_area_code, is_active'),
  ]);

  if (landmarksRes.error) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to load landmarks.',
    };
  }

  const zonesById = new Map<
    string,
    Pick<ZoneRecord, 'id' | 'name' | 'code' | 'pilot_area_code' | 'is_active'>
  >();
  for (const z of (zonesRes.data ?? []) as Pick<
    ZoneRecord,
    'id' | 'name' | 'code' | 'pilot_area_code' | 'is_active'
  >[]) {
    zonesById.set(z.id, z);
  }

  const landmarks: AdminLandmarkRow[] = (
    (landmarksRes.data ?? []) as LandmarkRecord[]
  ).map((row) => {
    const zone = zonesById.get(row.zone_id);
    return {
      id: row.id,
      zoneId: row.zone_id,
      name: row.name,
      slug: row.slug,
      zoneName: zone?.name ?? 'Unknown Zone',
      landmarkType: row.landmark_type,
      addressNote: row.address_note,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      isVerified: Boolean(row.is_verified),
      isActive: Boolean(row.is_active),
      verifiedAt: row.verified_at,
    };
  });

  return { ok: true, landmarks };
}

export async function createAdminLandmarkWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  payload: unknown
): Promise<
  | { ok: true; landmark: AdminLandmarkRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid landmark payload.' };
  }

  const body = payload as Record<string, unknown>;
  const zoneId = typeof body.zoneId === 'string' ? body.zoneId.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const landmarkType =
    typeof body.landmarkType === 'string' && body.landmarkType.trim()
      ? body.landmarkType.trim()
      : 'junction';
  const addressNote =
    typeof body.addressNote === 'string' && body.addressNote.trim()
      ? body.addressNote.trim().slice(0, 240)
      : null;
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const isVerified = body.isVerified === true;
  const isActive = body.isActive !== false;
  const rawSlug =
    typeof body.slug === 'string' && body.slug.trim()
      ? slugifyLandmarkName(body.slug)
      : slugifyLandmarkName(name);

  if (!zoneId) {
    return { ok: false, status: 400, error: 'Select a valid service zone.' };
  }
  if (name.length < 2 || name.length > 120) {
    return {
      ok: false,
      status: 400,
      error: 'Landmark name must be between 2 and 120 characters.',
    };
  }
  if (!rawSlug || rawSlug.length < 2) {
    return { ok: false, status: 400, error: 'Provide a valid landmark slug.' };
  }
  if (!isValidCoordinatePair(latitude, longitude)) {
    return {
      ok: false,
      status: 400,
      error: 'Provide valid WGS84 latitude and longitude coordinates.',
    };
  }

  const { data: zone, error: zoneError } = await supabase
    .from('zones')
    .select('id, name, boundary_geojson, is_active')
    .eq('id', zoneId)
    .maybeSingle<Pick<ZoneRecord, 'id' | 'name' | 'boundary_geojson' | 'is_active'>>();

  if (zoneError || !zone) {
    return { ok: false, status: 404, error: 'Selected service zone not found.' };
  }

  if (
    zone.boundary_geojson &&
    !isPointInGeoJsonPolygon({ latitude, longitude }, zone.boundary_geojson)
  ) {
    return {
      ok: false,
      status: 400,
      error: `Coordinates (${latitude.toFixed(5)}, ${longitude.toFixed(5)}) fall outside the saved boundary of ${zone.name}.`,
    };
  }

  const nowIso = new Date().toISOString();
  const { data: inserted, error: insertError } = await supabase
    .from('landmarks')
    .insert({
      zone_id: zone.id,
      name,
      slug: rawSlug,
      landmark_type: landmarkType,
      address_note: addressNote,
      latitude,
      longitude,
      is_verified: isVerified,
      verified_by_admin_id: isVerified ? adminUserId : null,
      verified_at: isVerified ? nowIso : null,
      is_active: isActive,
    })
    .select('*')
    .single<LandmarkRecord>();

  if (insertError || !inserted) {
    const isDuplicate = insertError?.code === '23505';
    return {
      ok: false,
      status: isDuplicate ? 409 : 400,
      error: isDuplicate
        ? 'A landmark with this slug already exists.'
        : insertError?.message || 'Unable to create landmark.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'landmark_created',
    target_table: 'landmarks',
    target_id: inserted.id,
    before_state: null,
    after_state: {
      name: inserted.name,
      zone_id: inserted.zone_id,
      is_verified: inserted.is_verified,
      is_active: inserted.is_active,
    },
    reason: isVerified
      ? 'Created and verified landmark.'
      : 'Created unverified landmark draft.',
  });

  return {
    ok: true,
    landmark: {
      id: inserted.id,
      zoneId: inserted.zone_id,
      name: inserted.name,
      slug: inserted.slug,
      zoneName: zone.name,
      landmarkType: inserted.landmark_type,
      addressNote: inserted.address_note,
      latitude: Number(inserted.latitude),
      longitude: Number(inserted.longitude),
      isVerified: Boolean(inserted.is_verified),
      isActive: Boolean(inserted.is_active),
      verifiedAt: inserted.verified_at,
    },
  };
}

export async function updateAdminLandmarkWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  landmarkId: string,
  payload: unknown
): Promise<
  | { ok: true; landmark: AdminLandmarkRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid landmark update payload.' };
  }

  const { data: existing, error: fetchError } = await supabase
    .from('landmarks')
    .select('*')
    .eq('id', landmarkId)
    .maybeSingle<LandmarkRecord>();

  if (fetchError || !existing) {
    return { ok: false, status: 404, error: 'Landmark not found.' };
  }

  const body = payload as Record<string, unknown>;
  const updates: Record<string, unknown> = {};

  const targetZoneId =
    typeof body.zoneId === 'string' && body.zoneId.trim()
      ? body.zoneId.trim()
      : existing.zone_id;
  const targetLat =
    body.latitude !== undefined ? Number(body.latitude) : Number(existing.latitude);
  const targetLng =
    body.longitude !== undefined
      ? Number(body.longitude)
      : Number(existing.longitude);

  if (!isValidCoordinatePair(targetLat, targetLng)) {
    return {
      ok: false,
      status: 400,
      error: 'Coordinates must be valid WGS84 latitude and longitude values.',
    };
  }

  const { data: zone } = await supabase
    .from('zones')
    .select('id, name, boundary_geojson')
    .eq('id', targetZoneId)
    .maybeSingle<Pick<ZoneRecord, 'id' | 'name' | 'boundary_geojson'>>();

  if (!zone) {
    return { ok: false, status: 404, error: 'Target service zone not found.' };
  }

  if (
    zone.boundary_geojson &&
    (body.latitude !== undefined ||
      body.longitude !== undefined ||
      body.zoneId !== undefined) &&
    !isPointInGeoJsonPolygon(
      { latitude: targetLat, longitude: targetLng },
      zone.boundary_geojson
    )
  ) {
    return {
      ok: false,
      status: 400,
      error: `Updated coordinates fall outside the saved boundary of ${zone.name}.`,
    };
  }

  if (typeof body.name === 'string') {
    const cleanName = body.name.trim();
    if (cleanName.length < 2 || cleanName.length > 120) {
      return {
        ok: false,
        status: 400,
        error: 'Landmark name must be between 2 and 120 characters.',
      };
    }
    updates.name = cleanName;
  }

  if (typeof body.landmarkType === 'string' && body.landmarkType.trim()) {
    updates.landmark_type = body.landmarkType.trim();
  }
  if (body.addressNote !== undefined) {
    updates.address_note =
      typeof body.addressNote === 'string' && body.addressNote.trim()
        ? body.addressNote.trim().slice(0, 240)
        : null;
  }
  if (body.zoneId !== undefined) updates.zone_id = targetZoneId;
  if (body.latitude !== undefined) updates.latitude = targetLat;
  if (body.longitude !== undefined) updates.longitude = targetLng;

  if (typeof body.isVerified === 'boolean') {
    updates.is_verified = body.isVerified;
    updates.verified_by_admin_id = body.isVerified ? adminUserId : null;
    updates.verified_at = body.isVerified ? new Date().toISOString() : null;
  }

  if (typeof body.isActive === 'boolean') {
    updates.is_active = body.isActive;
  }

  if (Object.keys(updates).length === 0) {
    return { ok: false, status: 400, error: 'No landmark changes supplied.' };
  }

  const { data: updated, error: updateError } = await supabase
    .from('landmarks')
    .update(updates)
    .eq('id', landmarkId)
    .select('*')
    .single<LandmarkRecord>();

  if (updateError || !updated) {
    return {
      ok: false,
      status: 400,
      error: updateError?.message || 'Unable to update landmark.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'landmark_updated',
    target_table: 'landmarks',
    target_id: updated.id,
    before_state: {
      name: existing.name,
      zone_id: existing.zone_id,
      is_verified: existing.is_verified,
      is_active: existing.is_active,
    },
    after_state: {
      name: updated.name,
      zone_id: updated.zone_id,
      is_verified: updated.is_verified,
      is_active: updated.is_active,
    },
    reason:
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 300)
        : 'Updated landmark configuration.',
  });

  return {
    ok: true,
    landmark: {
      id: updated.id,
      zoneId: updated.zone_id,
      name: updated.name,
      slug: updated.slug,
      zoneName: zone.name,
      landmarkType: updated.landmark_type,
      addressNote: updated.address_note,
      latitude: Number(updated.latitude),
      longitude: Number(updated.longitude),
      isVerified: Boolean(updated.is_verified),
      isActive: Boolean(updated.is_active),
      verifiedAt: updated.verified_at,
    },
  };
}
