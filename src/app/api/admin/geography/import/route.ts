import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  MAX_GEO_IMPORT_BYTES,
  createAdminGeographyStore,
  importGeographyCatalogueWithStore,
} from '@/lib/admin/geography';

/**
 * POST /api/admin/geography/import
 * Supports:
 *  - mode: "preview" -> validates GeoJSON FeatureCollection without writing to DB
 *  - mode: "commit"  -> requires confirmImport: true, idempotently upserts
 *    geo_datasets -> geo_states -> geo_lgas -> geo_wards, logs audit entry,
 *    and NEVER modifies public.zones or auto-activates any service zone.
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
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_GEO_IMPORT_BYTES) {
      return NextResponse.json(
        {
          error: `GeoJSON import payload exceeds the ${Math.round(MAX_GEO_IMPORT_BYTES / (1024 * 1024))} MB limit. Filter by state before uploading.`,
          code: 'payload_too_large',
        },
        { status: 413 }
      );
    }
  }

  let body: unknown;
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_GEO_IMPORT_BYTES) {
      return NextResponse.json(
        {
          error: `GeoJSON import payload exceeds the ${Math.round(MAX_GEO_IMPORT_BYTES / (1024 * 1024))} MB limit. Filter by state before uploading.`,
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

  const store = createAdminGeographyStore(supabase);
  const result = await importGeographyCatalogueWithStore(
    store,
    adminProfileId,
    body
  );

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        code: result.code,
        ...(result.preview ? { preview: result.preview } : {}),
      },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      mode: result.mode,
      preview: result.preview,
      ...(result.commitResult ? { commitResult: result.commitResult } : {}),
    },
    { status: 200 }
  );
}
