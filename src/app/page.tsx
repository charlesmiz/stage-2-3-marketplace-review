import { getVerifiedCustomerSession } from '@/lib/auth/customer-session';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadCustomerRidesBundle } from '@/lib/marketplace/customer-views';
import { CustomerShell } from '@/components/shells/CustomerShell';
import type {
  CustomerActiveRideView,
  CustomerDestinationOption,
  CustomerRideHistoryItem,
} from '@/components/customer/types';
import type { LandmarkRecord, ZoneRecord } from '@/types/database';

export const dynamic = 'force-dynamic';

export default async function CustomerHomePage() {
  const { session, dbConfigured } = await getVerifiedCustomerSession();

  let initialDestinations: CustomerDestinationOption[] = [];
  let initialActiveRide: CustomerActiveRideView | null = null;
  let initialRideHistory: CustomerRideHistoryItem[] = [];

  if (dbConfigured) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const [zonesRes, landmarksRes] = await Promise.all([
        supabase
          .from('zones')
          .select('id, pilot_area_code, name')
          .eq('is_active', true)
          .order('name', { ascending: true }),
        supabase
          .from('landmarks')
          .select(
            'id, zone_id, name, slug, landmark_type, address_note, latitude, longitude'
          )
          .eq('is_verified', true)
          .eq('is_active', true)
          .order('name', { ascending: true }),
      ]);

      const activeZones = new Map<string, Pick<ZoneRecord, 'id' | 'pilot_area_code' | 'name'>>();
      for (const z of (zonesRes.data ?? []) as Pick<
        ZoneRecord,
        'id' | 'pilot_area_code' | 'name'
      >[]) {
        activeZones.set(z.id, z);
      }

      initialDestinations = ((landmarksRes.data ?? []) as Pick<
        LandmarkRecord,
        | 'id'
        | 'zone_id'
        | 'name'
        | 'slug'
        | 'landmark_type'
        | 'address_note'
        | 'latitude'
        | 'longitude'
      >[])
        .filter((lm) => activeZones.has(lm.zone_id))
        .map((lm) => {
          const zone = activeZones.get(lm.zone_id)!;
          return {
            id: lm.id,
            name: lm.name,
            slug: lm.slug,
            zoneId: lm.zone_id,
            zoneName: zone.name,
            pilotAreaCode: zone.pilot_area_code,
            landmarkType: lm.landmark_type,
            addressNote: lm.address_note,
            latitude: Number(lm.latitude),
            longitude: Number(lm.longitude),
          };
        });

      if (session?.customerId) {
        const bundle = await loadCustomerRidesBundle(supabase, session.customerId);
        initialActiveRide = bundle.activeRide;
        initialRideHistory = bundle.history;
      }
    }
  }

  return (
    <CustomerShell
      initialSession={{
        dbConfigured,
        authenticated: Boolean(session),
        userId: session?.userId ?? null,
        customerId: session?.customerId ?? null,
        isAnonymous: session?.isAnonymous ?? false,
        displayName: session?.displayName ?? null,
        contactPhone: session?.contactPhone ?? null,
        phoneVerified: session?.phoneVerified ?? false,
      }}
      initialDestinations={initialDestinations}
      initialActiveRide={initialActiveRide}
      initialRideHistory={initialRideHistory}
    />
  );
}
