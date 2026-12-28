import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { RideRequestStatus } from '@/types/database';

function computeAuditIpHash(request: NextRequest): string | null {
  const secret = (process.env.ADMIN_AUDIT_IP_HMAC_SECRET ?? '').trim();
  if (secret.length < 16) return null;
  const rawIp =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    '';
  if (!rawIp) return null;
  return crypto.createHmac('sha256', secret).update(rawIp).digest('hex');
}

/**
 * POST /api/admin/monitoring/[requestId]/close
 * Protected active-administrator operational closure for stuck/disputed trips.
 * Requires a written reason (>= 10 chars), releases the matched rider, and
 * writes immutable records to BOTH `events` and `admin_audit_logs`.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ requestId: string }> }
) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireAdminSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Invalid admin closure payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const targetStatus = input.targetStatus as RideRequestStatus;
  const reason =
    typeof input.reason === 'string' ? input.reason.trim() : '';

  if (
    targetStatus !== 'cancelled' &&
    targetStatus !== 'expired' &&
    targetStatus !== 'completed'
  ) {
    return NextResponse.json(
      { error: 'Target closure status must be cancelled, expired, or completed.' },
      { status: 400 }
    );
  }

  if (reason.length < 10) {
    return NextResponse.json(
      {
        error:
          'Provide a clear administrative reason of at least 10 characters.',
      },
      { status: 400 }
    );
  }

  const { requestId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const ipHash = computeAuditIpHash(request);
  const { data, error } = await supabase.rpc('admin_close_stuck_ride', {
    p_ride_request_id: requestId,
    p_target_status: targetStatus,
    p_reason: reason,
    p_ip_hash: ipHash,
  });

  if (error) {
    const status =
      error.code === '42501'
        ? 403
        : error.code === 'P0002'
          ? 404
          : error.code === '40001'
            ? 409
            : 400;
    return NextResponse.json({ error: error.message }, { status });
  }

  const result = Array.isArray(data) ? data[0] : data;
  return NextResponse.json({ closure: result }, { status: 200 });
}
