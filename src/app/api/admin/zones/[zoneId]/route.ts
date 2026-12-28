import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  MAX_ZONE_PAYLOAD_BYTES,
  createAdminZonesStore,
  patchAdminZoneWithStore,
} from '@/lib/admin/zones';

/**
 * PATCH /api/admin/zones/[zoneId]
 * Supports editing zone details/boundary, deliberate activation (with explicit confirmation,
 * saved-boundary re-validation, and single-pilot-area conflict enforcement), and deliberate
 * deactivation using the authenticated admin's ordinary session-bound Supabase client.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ zoneId: string }> }
) {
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

  const { zoneId } = await context.params;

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
  const result = await patchAdminZoneWithStore(
    store,
    adminProfileId,
    zoneId,
    body
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      zone: result.zone,
      ...(result.remainingActiveZonesCount !== undefined
        ? { remainingActiveZonesCount: result.remainingActiveZonesCount }
        : {}),
      ...(result.distinctActivePilotAreas !== undefined
        ? { distinctActivePilotAreas: result.distinctActivePilotAreas }
        : {}),
    },
    { status: 200 }
  );
}
