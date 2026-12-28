import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/admin';
import {
  MAX_REVIEW_PAYLOAD_BYTES,
  computeServerAuditIpHash,
  createAdminAuthEmailLookup,
  createAdminRiderReadStore,
  createAdminRiderReviewRpcStore,
  executeAdminRiderReviewWithStore,
} from '@/lib/admin/rider-reviews';

/**
 * POST /api/admin/rider-applications/[profileId]/review
 * Executes an authoritative Migration 0011 administrative review transition via
 * `public.admin_review_rider_application(...)`.
 *
 * Security boundaries:
 * 1. Verifies same-origin/CSRF header via `verifyMutationOrigin(request)`.
 * 2. Verifies active non-anonymous administrator session via `requireAdminSession()`.
 * 3. Derives `p_admin_user_id` exclusively from the verified server session.
 * 4. Invokes the Migration 0011 RPC through the server-only service-role client
 *    (Migration 0011 grants EXECUTE to `service_role` only; never uses direct table UPDATEs).
 * 5. Does NOT write duplicate audit or verification history rows — Migration 0011 records both atomically.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ profileId: string }> }
) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.', code: 'invalid_origin' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const adminUserId = authResult.context.profile?.id;
  if (!adminUserId) {
    return NextResponse.json(
      { error: 'Verified administrator profile is required.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REVIEW_PAYLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Request payload exceeds the ${Math.round(MAX_REVIEW_PAYLOAD_BYTES / 1024)} KB limit.`,
          code: 'payload_too_large',
        },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  let rawBody: unknown;
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_REVIEW_PAYLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Request payload exceeds the ${Math.round(MAX_REVIEW_PAYLOAD_BYTES / 1024)} KB limit.`,
          code: 'payload_too_large',
        },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    rawBody = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.', code: 'invalid_json' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const serviceRoleClient = getSupabaseServiceRoleClient();
  if (!serviceRoleClient) {
    return NextResponse.json(
      {
        error:
          'Server-side privileged review credentials are not configured in this environment.',
        code: 'service_role_unavailable',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { profileId } = await context.params;
  const serverIpHash = computeServerAuditIpHash(request.headers);

  const result = await executeAdminRiderReviewWithStore({
    rpcStore: createAdminRiderReviewRpcStore(serviceRoleClient),
    readStore: createAdminRiderReadStore(supabase),
    emailLookup: createAdminAuthEmailLookup(serviceRoleClient),
    adminUserId,
    riderProfileId: profileId,
    rawBody,
    serverIpHash,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      reviewResult: result.reviewResult,
      application: result.application,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
