import { NextResponse, type NextRequest } from 'next/server';
import { requireCustomerSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { hydrateCustomerActiveRide } from '@/lib/marketplace/customer-views';
import { dispatchMatchingBatchForRequest } from '@/lib/marketplace/dispatcher';
import type { LandmarkRecord, RideRequestRecord, ZoneRecord } from '@/types/database';

/**
 * GET /api/customer/requests/[requestId]
 * Owner-only ride request view (RLS enforced).
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ requestId: string }> }
) {
  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const { requestId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const { data: initialRide, error } = await supabase
    .from('ride_requests')
    .select('*')
    .eq('id', requestId)
    .eq('customer_id', auth.customer.customerId)
    .maybeSingle<RideRequestRecord>();

  if (error || !initialRide) {
    return NextResponse.json(
      { error: 'Ride request not found.' },
      { status: 404 }
    );
  }

  let ride = initialRide;
  if (ride.status === 'open' || ride.status === 'negotiating') {
    try {
      await dispatchMatchingBatchForRequest(ride.id);
      const { data: refreshed } = await supabase
        .from('ride_requests')
        .select('*')
        .eq('id', requestId)
        .eq('customer_id', auth.customer.customerId)
        .maybeSingle<RideRequestRecord>();
      if (refreshed) ride = refreshed;
    } catch {
      // Proceed with current row if dispatch service is unconfigured
    }
  }

  const landmarkIds = [
    ride.pickup_landmark_id,
    ride.dropoff_landmark_id,
  ].filter((id): id is string => Boolean(id));
  const zoneIds = [ride.pickup_zone_id, ride.dropoff_zone_id].filter(Boolean);

  const [landmarksRes, zonesRes, feedbackRes] = await Promise.all([
    supabase
      .from('landmarks')
      .select('id, name, latitude, longitude')
      .in('id', landmarkIds),
    supabase.from('zones').select('id, name').in('id', zoneIds),
    supabase
      .from('feedback')
      .select('id')
      .eq('ride_request_id', ride.id)
      .eq('author_role', 'customer')
      .maybeSingle(),
  ]);

  const landmarksById = new Map(
    ((landmarksRes.data ?? []) as Pick<
      LandmarkRecord,
      'id' | 'name' | 'latitude' | 'longitude'
    >[]).map((l) => [l.id, l])
  );
  const zonesById = new Map(
    ((zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]).map((z) => [
      z.id,
      z.name,
    ])
  );

  const view = await hydrateCustomerActiveRide(
    supabase,
    ride,
    landmarksById,
    zonesById,
    Boolean(feedbackRes.data)
  );

  return NextResponse.json({ ride: view }, { status: 200 });
}
