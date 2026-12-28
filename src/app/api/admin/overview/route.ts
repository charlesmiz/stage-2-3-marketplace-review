import { NextResponse } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export async function GET() {
  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const [zones, landmarks, invitations, riders, routePrices, zonePrices, auditLogs] =
    await Promise.all([
      supabase.from('zones').select('id', { count: 'exact', head: true }),
      supabase.from('landmarks').select('id', { count: 'exact', head: true }),
      supabase.from('invitations').select('id', { count: 'exact', head: true }),
      supabase.from('riders').select('profile_id', { count: 'exact', head: true }),
      supabase
        .from('directional_route_prices')
        .select('id', { count: 'exact', head: true }),
      supabase
        .from('directional_zone_prices')
        .select('id', { count: 'exact', head: true }),
      supabase.from('admin_audit_logs').select('id', { count: 'exact', head: true }),
    ]);

  return NextResponse.json({
    admin: {
      id: authResult.context.profile?.id,
      fullName: authResult.context.profile?.full_name,
    },
    counts: {
      zones: zones.count ?? 0,
      landmarks: landmarks.count ?? 0,
      invitations: invitations.count ?? 0,
      riders: riders.count ?? 0,
      directionalRoutePrices: routePrices.count ?? 0,
      directionalZonePrices: zonePrices.count ?? 0,
      adminAuditLogs: auditLogs.count ?? 0,
    },
  });
}
