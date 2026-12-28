import { NextResponse } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadRiderMarketplaceBundle } from '@/lib/marketplace/rider-views';

/**
 * GET /api/rider/requests
 * Returns strictly privacy-projected active ride, incoming pre-agreement
 * notified requests, and rider history for an active, approved rider.
 */
export async function GET() {
  const auth = await requireRiderSession({ requireApproved: true });
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const riderId = auth.context.profile?.id;
  if (!riderId) {
    return NextResponse.json(
      { error: 'Verified rider profile is required.' },
      { status: 403 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const bundle = await loadRiderMarketplaceBundle(supabase, riderId);
  return NextResponse.json(bundle, { status: 200 });
}
