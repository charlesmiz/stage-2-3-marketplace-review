import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  createAdminGeographyStore,
  listGeographyCatalogueWithStore,
} from '@/lib/admin/geography';

const uuidParamSchema = z.string().uuid();

/**
 * GET /api/admin/geography
 * Returns the hierarchical reference geography catalogue
 * (Nigeria -> States -> LGAs -> Operational/Electoral Wards)
 * using the authenticated administrator's ordinary session-bound Supabase client.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const rawStateId = searchParams.get('stateId');
  const rawLgaId = searchParams.get('lgaId');
  const rawSearch = searchParams.get('search');

  let stateId: string | undefined;
  if (rawStateId) {
    const parsed = uuidParamSchema.safeParse(rawStateId);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid stateId filter.', code: 'invalid_state_id' },
        { status: 400 }
      );
    }
    stateId = parsed.data;
  }

  let lgaId: string | undefined;
  if (rawLgaId) {
    const parsed = uuidParamSchema.safeParse(rawLgaId);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid lgaId filter.', code: 'invalid_lga_id' },
        { status: 400 }
      );
    }
    lgaId = parsed.data;
  }

  const search =
    rawSearch && rawSearch.trim().length > 0
      ? rawSearch.trim().slice(0, 100)
      : undefined;

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const store = createAdminGeographyStore(supabase);
  const result = await listGeographyCatalogueWithStore(store, {
    stateId,
    lgaId,
    search,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      migrationReady: result.migrationReady,
      datasets: result.datasets,
      states: result.states,
      lgas: result.lgas,
      wards: result.wards,
    },
    { status: 200 }
  );
}
