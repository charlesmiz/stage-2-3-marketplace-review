import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getActivePilotAreasWithClient } from '@/lib/rider/application';

/**
 * Read-only availability endpoint returning distinct active `pilot_area_code` values
 * from `public.zones` using the ordinary public active-zone RLS read grant.
 * Never hardcodes or activates any service zone.
 */
export async function GET() {
  try {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json(
        {
          dbConfigured: false,
          activePilotAreas: [],
          status: 'unavailable',
          autoSelectedCode: null,
          error: 'Service area lookup is unavailable because the database is not configured.',
        },
        { status: 503 }
      );
    }

    const result = await getActivePilotAreasWithClient(supabase);
    if (result.error) {
      return NextResponse.json(
        {
          dbConfigured: true,
          activePilotAreas: [],
          status: 'unavailable',
          autoSelectedCode: null,
          error: result.error,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      dbConfigured: true,
      activePilotAreas: result.activePilotAreas,
      status: result.status,
      autoSelectedCode: result.autoSelectedCode,
    });
  } catch {
    return NextResponse.json(
      {
        dbConfigured: true,
        activePilotAreas: [],
        status: 'unavailable',
        autoSelectedCode: null,
        error: 'Unable to check active pilot service areas right now.',
      },
      { status: 500 }
    );
  }
}
