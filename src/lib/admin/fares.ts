import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  LandmarkRecord,
  ZoneRecord,
} from '@/types/database';
import type { AdminFareRow } from '@/components/admin/types';
import { validateFareBand } from '@/lib/marketplace/fares';

export async function listAdminRouteFaresWithClient(
  supabase: SupabaseClient
): Promise<
  | { ok: true; routeFares: AdminFareRow[] }
  | { ok: false; status: number; error: string }
> {
  const [faresRes, landmarksRes] = await Promise.all([
    supabase
      .from('directional_route_prices')
      .select('*')
      .order('updated_at', { ascending: false }),
    supabase.from('landmarks').select('id, name'),
  ]);

  if (faresRes.error) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to load directional route fares.',
    };
  }

  const namesById = new Map<string, string>();
  for (const lm of (landmarksRes.data ?? []) as Pick<
    LandmarkRecord,
    'id' | 'name'
  >[]) {
    namesById.set(lm.id, lm.name);
  }

  const routeFares: AdminFareRow[] = (
    (faresRes.data ?? []) as DirectionalRoutePriceRecord[]
  ).map((row) => ({
    id: row.id,
    originId: row.origin_landmark_id,
    destinationId: row.destination_landmark_id,
    originLabel: namesById.get(row.origin_landmark_id) ?? 'Unknown Landmark',
    destinationLabel:
      namesById.get(row.destination_landmark_id) ?? 'Unknown Landmark',
    minFareNgn: row.min_fare_ngn,
    recommendedFareNgn: row.recommended_fare_ngn,
    maxFareNgn: row.max_fare_ngn,
    isActive: Boolean(row.is_active),
    updatedAt: row.updated_at,
  }));

  return { ok: true, routeFares };
}

export async function createAdminRouteFareWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  payload: unknown
): Promise<
  | { ok: true; fare: AdminFareRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid route fare payload.' };
  }

  const body = payload as Record<string, unknown>;
  const originLandmarkId =
    typeof body.originLandmarkId === 'string'
      ? body.originLandmarkId.trim()
      : '';
  const destinationLandmarkId =
    typeof body.destinationLandmarkId === 'string'
      ? body.destinationLandmarkId.trim()
      : '';

  if (!originLandmarkId || !destinationLandmarkId) {
    return {
      ok: false,
      status: 400,
      error: 'Origin and destination landmarks are required.',
    };
  }
  if (originLandmarkId === destinationLandmarkId) {
    return {
      ok: false,
      status: 400,
      error: 'Origin and destination landmarks must be distinct.',
    };
  }

  const band = validateFareBand({
    minFareNgn: body.minFareNgn,
    recommendedFareNgn: body.recommendedFareNgn,
    maxFareNgn: body.maxFareNgn,
  });
  if (!band.ok) {
    return { ok: false, status: 400, error: band.error };
  }

  const { data: landmarks } = await supabase
    .from('landmarks')
    .select('id, name')
    .in('id', [originLandmarkId, destinationLandmarkId]);

  const byId = new Map<string, string>(
    ((landmarks ?? []) as Pick<LandmarkRecord, 'id' | 'name'>[]).map((l) => [
      l.id,
      l.name,
    ])
  );
  if (!byId.has(originLandmarkId) || !byId.has(destinationLandmarkId)) {
    return {
      ok: false,
      status: 404,
      error: 'Origin or destination landmark was not found.',
    };
  }

  const { data: inserted, error: insertError } = await supabase
    .from('directional_route_prices')
    .insert({
      origin_landmark_id: originLandmarkId,
      destination_landmark_id: destinationLandmarkId,
      min_fare_ngn: band.minFareNgn,
      recommended_fare_ngn: band.recommendedFareNgn,
      max_fare_ngn: band.maxFareNgn,
      is_active: body.isActive !== false,
      updated_by_admin_id: adminUserId,
    })
    .select('*')
    .single<DirectionalRoutePriceRecord>();

  if (insertError || !inserted) {
    const isDuplicate = insertError?.code === '23505';
    return {
      ok: false,
      status: isDuplicate ? 409 : 400,
      error: isDuplicate
        ? 'A directional route fare for this exact origin -> destination pair already exists.'
        : insertError?.message || 'Unable to save directional route fare.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'route_fare_created',
    target_table: 'directional_route_prices',
    target_id: inserted.id,
    before_state: null,
    after_state: {
      origin_landmark_id: inserted.origin_landmark_id,
      destination_landmark_id: inserted.destination_landmark_id,
      min_fare_ngn: inserted.min_fare_ngn,
      recommended_fare_ngn: inserted.recommended_fare_ngn,
      max_fare_ngn: inserted.max_fare_ngn,
      is_active: inserted.is_active,
    },
    reason: 'Created directional route fare guidance.',
  });

  return {
    ok: true,
    fare: {
      id: inserted.id,
      originId: inserted.origin_landmark_id,
      destinationId: inserted.destination_landmark_id,
      originLabel: byId.get(inserted.origin_landmark_id) ?? 'Unknown',
      destinationLabel: byId.get(inserted.destination_landmark_id) ?? 'Unknown',
      minFareNgn: inserted.min_fare_ngn,
      recommendedFareNgn: inserted.recommended_fare_ngn,
      maxFareNgn: inserted.max_fare_ngn,
      isActive: Boolean(inserted.is_active),
      updatedAt: inserted.updated_at,
    },
  };
}

export async function updateAdminRouteFareWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  priceId: string,
  payload: unknown
): Promise<
  | { ok: true; fare: AdminFareRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid route fare update payload.' };
  }

  const { data: existing } = await supabase
    .from('directional_route_prices')
    .select('*')
    .eq('id', priceId)
    .maybeSingle<DirectionalRoutePriceRecord>();

  if (!existing) {
    return { ok: false, status: 404, error: 'Directional route fare not found.' };
  }

  const body = payload as Record<string, unknown>;
  const band = validateFareBand({
    minFareNgn: body.minFareNgn ?? existing.min_fare_ngn,
    recommendedFareNgn:
      body.recommendedFareNgn ?? existing.recommended_fare_ngn,
    maxFareNgn: body.maxFareNgn ?? existing.max_fare_ngn,
  });
  if (!band.ok) {
    return { ok: false, status: 400, error: band.error };
  }

  const nextActive =
    typeof body.isActive === 'boolean' ? body.isActive : existing.is_active;

  const { data: updated, error: updateError } = await supabase
    .from('directional_route_prices')
    .update({
      min_fare_ngn: band.minFareNgn,
      recommended_fare_ngn: band.recommendedFareNgn,
      max_fare_ngn: band.maxFareNgn,
      is_active: nextActive,
      updated_by_admin_id: adminUserId,
    })
    .eq('id', priceId)
    .select('*')
    .single<DirectionalRoutePriceRecord>();

  if (updateError || !updated) {
    return {
      ok: false,
      status: 400,
      error: updateError?.message || 'Unable to update directional route fare.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'route_fare_updated',
    target_table: 'directional_route_prices',
    target_id: updated.id,
    before_state: {
      min_fare_ngn: existing.min_fare_ngn,
      recommended_fare_ngn: existing.recommended_fare_ngn,
      max_fare_ngn: existing.max_fare_ngn,
      is_active: existing.is_active,
    },
    after_state: {
      min_fare_ngn: updated.min_fare_ngn,
      recommended_fare_ngn: updated.recommended_fare_ngn,
      max_fare_ngn: updated.max_fare_ngn,
      is_active: updated.is_active,
    },
    reason: 'Updated directional route fare guidance.',
  });

  const { data: landmarks } = await supabase
    .from('landmarks')
    .select('id, name')
    .in('id', [updated.origin_landmark_id, updated.destination_landmark_id]);

  const byId = new Map<string, string>(
    ((landmarks ?? []) as Pick<LandmarkRecord, 'id' | 'name'>[]).map((l) => [
      l.id,
      l.name,
    ])
  );

  return {
    ok: true,
    fare: {
      id: updated.id,
      originId: updated.origin_landmark_id,
      destinationId: updated.destination_landmark_id,
      originLabel: byId.get(updated.origin_landmark_id) ?? 'Unknown',
      destinationLabel: byId.get(updated.destination_landmark_id) ?? 'Unknown',
      minFareNgn: updated.min_fare_ngn,
      recommendedFareNgn: updated.recommended_fare_ngn,
      maxFareNgn: updated.max_fare_ngn,
      isActive: Boolean(updated.is_active),
      updatedAt: updated.updated_at,
    },
  };
}

export async function listAdminZoneFaresWithClient(
  supabase: SupabaseClient
): Promise<
  | { ok: true; zoneFares: AdminFareRow[] }
  | { ok: false; status: number; error: string }
> {
  const [faresRes, zonesRes] = await Promise.all([
    supabase
      .from('directional_zone_prices')
      .select('*')
      .order('updated_at', { ascending: false }),
    supabase.from('zones').select('id, name'),
  ]);

  if (faresRes.error) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to load directional zone fares.',
    };
  }

  const namesById = new Map<string, string>();
  for (const z of (zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]) {
    namesById.set(z.id, z.name);
  }

  const zoneFares: AdminFareRow[] = (
    (faresRes.data ?? []) as DirectionalZonePriceRecord[]
  ).map((row) => ({
    id: row.id,
    originId: row.origin_zone_id,
    destinationId: row.destination_zone_id,
    originLabel: namesById.get(row.origin_zone_id) ?? 'Unknown Zone',
    destinationLabel: namesById.get(row.destination_zone_id) ?? 'Unknown Zone',
    minFareNgn: row.min_fare_ngn,
    recommendedFareNgn: row.recommended_fare_ngn,
    maxFareNgn: row.max_fare_ngn,
    isActive: Boolean(row.is_active),
    updatedAt: row.updated_at,
  }));

  return { ok: true, zoneFares };
}

export async function createAdminZoneFareWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  payload: unknown
): Promise<
  | { ok: true; fare: AdminFareRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid zone fare payload.' };
  }

  const body = payload as Record<string, unknown>;
  const originZoneId =
    typeof body.originZoneId === 'string' ? body.originZoneId.trim() : '';
  const destinationZoneId =
    typeof body.destinationZoneId === 'string'
      ? body.destinationZoneId.trim()
      : '';

  if (!originZoneId || !destinationZoneId) {
    return {
      ok: false,
      status: 400,
      error: 'Origin and destination service zones are required.',
    };
  }

  const band = validateFareBand({
    minFareNgn: body.minFareNgn,
    recommendedFareNgn: body.recommendedFareNgn,
    maxFareNgn: body.maxFareNgn,
  });
  if (!band.ok) {
    return { ok: false, status: 400, error: band.error };
  }

  const { data: zones } = await supabase
    .from('zones')
    .select('id, name')
    .in('id', [originZoneId, destinationZoneId]);

  const byId = new Map<string, string>(
    ((zones ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]).map((z) => [
      z.id,
      z.name,
    ])
  );
  if (!byId.has(originZoneId) || !byId.has(destinationZoneId)) {
    return {
      ok: false,
      status: 404,
      error: 'Origin or destination service zone was not found.',
    };
  }

  const { data: inserted, error: insertError } = await supabase
    .from('directional_zone_prices')
    .insert({
      origin_zone_id: originZoneId,
      destination_zone_id: destinationZoneId,
      min_fare_ngn: band.minFareNgn,
      recommended_fare_ngn: band.recommendedFareNgn,
      max_fare_ngn: band.maxFareNgn,
      is_active: body.isActive !== false,
      updated_by_admin_id: adminUserId,
    })
    .select('*')
    .single<DirectionalZonePriceRecord>();

  if (insertError || !inserted) {
    const isDuplicate = insertError?.code === '23505';
    return {
      ok: false,
      status: isDuplicate ? 409 : 400,
      error: isDuplicate
        ? 'A directional zone fare for this exact origin -> destination zone pair already exists.'
        : insertError?.message || 'Unable to save directional zone fare.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'zone_fare_created',
    target_table: 'directional_zone_prices',
    target_id: inserted.id,
    before_state: null,
    after_state: {
      origin_zone_id: inserted.origin_zone_id,
      destination_zone_id: inserted.destination_zone_id,
      min_fare_ngn: inserted.min_fare_ngn,
      recommended_fare_ngn: inserted.recommended_fare_ngn,
      max_fare_ngn: inserted.max_fare_ngn,
      is_active: inserted.is_active,
    },
    reason: 'Created directional zone fare guidance.',
  });

  return {
    ok: true,
    fare: {
      id: inserted.id,
      originId: inserted.origin_zone_id,
      destinationId: inserted.destination_zone_id,
      originLabel: byId.get(inserted.origin_zone_id) ?? 'Unknown Zone',
      destinationLabel:
        byId.get(inserted.destination_zone_id) ?? 'Unknown Zone',
      minFareNgn: inserted.min_fare_ngn,
      recommendedFareNgn: inserted.recommended_fare_ngn,
      maxFareNgn: inserted.max_fare_ngn,
      isActive: Boolean(inserted.is_active),
      updatedAt: inserted.updated_at,
    },
  };
}

export async function updateAdminZoneFareWithClient(
  supabase: SupabaseClient,
  adminUserId: string,
  priceId: string,
  payload: unknown
): Promise<
  | { ok: true; fare: AdminFareRow }
  | { ok: false; status: number; error: string }
> {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 400, error: 'Invalid zone fare update payload.' };
  }

  const { data: existing } = await supabase
    .from('directional_zone_prices')
    .select('*')
    .eq('id', priceId)
    .maybeSingle<DirectionalZonePriceRecord>();

  if (!existing) {
    return { ok: false, status: 404, error: 'Directional zone fare not found.' };
  }

  const body = payload as Record<string, unknown>;
  const band = validateFareBand({
    minFareNgn: body.minFareNgn ?? existing.min_fare_ngn,
    recommendedFareNgn:
      body.recommendedFareNgn ?? existing.recommended_fare_ngn,
    maxFareNgn: body.maxFareNgn ?? existing.max_fare_ngn,
  });
  if (!band.ok) {
    return { ok: false, status: 400, error: band.error };
  }

  const nextActive =
    typeof body.isActive === 'boolean' ? body.isActive : existing.is_active;

  const { data: updated, error: updateError } = await supabase
    .from('directional_zone_prices')
    .update({
      min_fare_ngn: band.minFareNgn,
      recommended_fare_ngn: band.recommendedFareNgn,
      max_fare_ngn: band.maxFareNgn,
      is_active: nextActive,
      updated_by_admin_id: adminUserId,
    })
    .eq('id', priceId)
    .select('*')
    .single<DirectionalZonePriceRecord>();

  if (updateError || !updated) {
    return {
      ok: false,
      status: 400,
      error: updateError?.message || 'Unable to update directional zone fare.',
    };
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminUserId,
    action: 'zone_fare_updated',
    target_table: 'directional_zone_prices',
    target_id: updated.id,
    before_state: {
      min_fare_ngn: existing.min_fare_ngn,
      recommended_fare_ngn: existing.recommended_fare_ngn,
      max_fare_ngn: existing.max_fare_ngn,
      is_active: existing.is_active,
    },
    after_state: {
      min_fare_ngn: updated.min_fare_ngn,
      recommended_fare_ngn: updated.recommended_fare_ngn,
      max_fare_ngn: updated.max_fare_ngn,
      is_active: updated.is_active,
    },
    reason: 'Updated directional zone fare guidance.',
  });

  const { data: zones } = await supabase
    .from('zones')
    .select('id, name')
    .in('id', [updated.origin_zone_id, updated.destination_zone_id]);

  const byId = new Map<string, string>(
    ((zones ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]).map((z) => [
      z.id,
      z.name,
    ])
  );

  return {
    ok: true,
    fare: {
      id: updated.id,
      originId: updated.origin_zone_id,
      destinationId: updated.destination_zone_id,
      originLabel: byId.get(updated.origin_zone_id) ?? 'Unknown Zone',
      destinationLabel:
        byId.get(updated.destination_zone_id) ?? 'Unknown Zone',
      minFareNgn: updated.min_fare_ngn,
      recommendedFareNgn: updated.recommended_fare_ngn,
      maxFareNgn: updated.max_fare_ngn,
      isActive: Boolean(updated.is_active),
      updatedAt: updated.updated_at,
    },
  };
}
