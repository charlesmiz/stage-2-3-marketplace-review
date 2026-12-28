import { NextResponse, type NextRequest } from 'next/server';
import { requireCustomerSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * POST /api/customer/requests/[requestId]/cancel
 * Allows the owning customer to cancel their ride BEFORE trip start (draft,
 * open, negotiating, agreed, rider_en_route) with a required reason via the
 * atomic `transition_ride_lifecycle` RPC. Rejected once `in_progress`.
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

  const auth = await requireCustomerSession();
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

  const reason =
    body &&
    typeof body === 'object' &&
    typeof (body as Record<string, unknown>).reason === 'string'
      ? ((body as Record<string, unknown>).reason as string).trim()
      : '';

  if (reason.length < 3) {
    return NextResponse.json(
      { error: 'Please provide a brief cancellation reason.' },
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

  const { data, error } = await supabase.rpc('transition_ride_lifecycle', {
    p_ride_request_id: requestId,
    p_action: 'cancel',
    p_reason: reason,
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

  const row = Array.isArray(data) ? data[0] : data;
  return NextResponse.json({ ride: row }, { status: 200 });
}
