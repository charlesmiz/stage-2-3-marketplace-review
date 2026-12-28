import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { validateWholeNairaFare } from '@/lib/marketplace/fares';

/**
 * POST /api/rider/requests/[requestId]/respond
 * Allows an approved, notified rider to:
 *   - `accept`: atomically accept the customer's original fare (FOR UPDATE lock)
 *   - `counteroffer`: submit at most ONE counteroffer per request (idempotent)
 *   - `decline`: decline their notification without cancelling the request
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

  const auth = await requireRiderSession({ requireApproved: true });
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
      { error: 'Invalid rider response payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const action = input.action;
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim().slice(0, 128)
      : null;

  const { requestId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  if (action === 'accept') {
    const { data, error } = await supabase.rpc('rider_accept_ride_request', {
      p_ride_request_id: requestId,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      const status =
        error.code === '42501'
          ? 403
          : error.code === 'P0002'
            ? 404
            : error.code === '40001' || error.code === '23505'
              ? 409
              : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const agreement = Array.isArray(data) ? data[0] : data;
    return NextResponse.json({ action: 'accept', agreement }, { status: 200 });
  }

  if (action === 'counteroffer') {
    const fareCheck = validateWholeNairaFare(
      input.proposedFareNgn,
      'Counteroffer fare'
    );
    if (!fareCheck.ok) {
      return NextResponse.json({ error: fareCheck.error }, { status: 400 });
    }

    const note =
      typeof input.note === 'string' && input.note.trim()
        ? input.note.trim().slice(0, 250)
        : null;

    const { data, error } = await supabase.rpc('submit_rider_counteroffer', {
      p_ride_request_id: requestId,
      p_proposed_fare_ngn: fareCheck.value,
      p_note: note,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      const status =
        error.code === '42501'
          ? 403
          : error.code === 'P0002'
            ? 404
            : error.code === '40001' || error.code === '23505'
              ? 409
              : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const offer = Array.isArray(data) ? data[0] : data;
    return NextResponse.json(
      { action: 'counteroffer', offer },
      { status: 201 }
    );
  }

  if (action === 'decline') {
    const reason =
      typeof input.reason === 'string' && input.reason.trim()
        ? input.reason.trim().slice(0, 200)
        : 'Rider declined request';

    const { data, error } = await supabase.rpc('rider_decline_request', {
      p_ride_request_id: requestId,
      p_reason: reason,
    });

    if (error) {
      const status =
        error.code === '42501' ? 403 : error.code === 'P0002' ? 404 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const result = Array.isArray(data) ? data[0] : data;
    return NextResponse.json({ action: 'decline', result }, { status: 200 });
  }

  return NextResponse.json(
    { error: 'Action must be accept, counteroffer, or decline.' },
    { status: 400 }
  );
}
