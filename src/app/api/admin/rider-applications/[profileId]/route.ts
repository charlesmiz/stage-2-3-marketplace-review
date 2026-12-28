import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/admin';
import {
  createAdminAuthEmailLookup,
  createAdminRiderReadStore,
  getAdminRiderApplicationDetailWithStore,
} from '@/lib/admin/rider-reviews';

/**
 * GET /api/admin/rider-applications/[profileId]
 * Returns complete permitted review details and chronological verification history
 * for a single rider, read under the verified administrator's RLS session.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ profileId: string }> }
) {
  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { profileId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const readStore = createAdminRiderReadStore(supabase);
  const emailLookup = createAdminAuthEmailLookup(getSupabaseServiceRoleClient());

  const result = await getAdminRiderApplicationDetailWithStore(
    readStore,
    profileId,
    emailLookup
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { application: result.application },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
