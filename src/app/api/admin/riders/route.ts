import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/admin';
import {
  createAdminAuthEmailLookup,
  createAdminRiderReadStore,
  listAdminRidersWithStore,
} from '@/lib/admin/rider-reviews';

/**
 * GET /api/admin/riders
 * Returns the full administrative rider directory (pending, approved, rejected, suspended)
 * with filtering by approval status, verification status, pilot area, search, and pagination.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const sp = request.nextUrl.searchParams;
  const rawQuery: Record<string, unknown> = {
    approvalStatus: sp.get('approvalStatus') ?? undefined,
    verificationStatus: sp.get('verificationStatus') ?? undefined,
    pilotArea: sp.get('pilotArea') ?? undefined,
    search: sp.get('search') ?? undefined,
    page: sp.get('page') ?? undefined,
    pageSize: sp.get('pageSize') ?? undefined,
  };

  const readStore = createAdminRiderReadStore(supabase);
  const emailLookup = createAdminAuthEmailLookup(getSupabaseServiceRoleClient());

  const result = await listAdminRidersWithStore(readStore, rawQuery, emailLookup);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      riders: result.riders,
      pagination: result.pagination,
      summary: result.summary,
      pilotAreas: result.pilotAreas,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
