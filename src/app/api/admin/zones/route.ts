import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  MAX_ZONE_PAYLOAD_BYTES,
  createAdminZoneWithStore,
  createAdminZonesStore,
  listAdminZonesWithStore,
} from '@/lib/admin/zones';

/**
 * GET /api/admin/zones
 * Returns all service zones visible to the authenticated active administrator
 * using their ordinary session-bound Supabase client (RLS enforced, never service_role).
 */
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

  const store = createAdminZonesStore(supabase);
  const result = await listAdminZonesWithStore(store);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json({ zones: result.zones }, { status: 200 });
}

/**
 * POST /api/admin/zones
 * Creates a new service zone strictly as an inactive draft (`is_active = false`)
 * with `created_by_admin_id` derived from the verified administrator profile.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status }
    );
  }

  const adminProfileId = authResult.context.profile?.id;
  if (!adminProfileId) {
    return NextResponse.json(
      { error: 'Verified administrator profile is required.' },
      { status: 403 }
    );
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_ZONE_PAYLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Request payload exceeds the ${Math.round(MAX_ZONE_PAYLOAD_BYTES / 1024)} KB limit.`,
          code: 'payload_too_large',
        },
        { status: 413 }
      );
    }
  }

  let body: unknown;
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_ZONE_PAYLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Request payload exceeds the ${Math.round(MAX_ZONE_PAYLOAD_BYTES / 1024)} KB limit.`,
          code: 'payload_too_large',
        },
        { status: 413 }
      );
    }
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.', code: 'invalid_json' },
      { status: 400 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const store = createAdminZonesStore(supabase);
  const result = await createAdminZoneWithStore(store, adminProfileId, body);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      zone: result.zone,
      message:
        'Service zone draft created. Draw and save a valid boundary polygon before activating it.',
    },
    { status: 201 }
  );
}
