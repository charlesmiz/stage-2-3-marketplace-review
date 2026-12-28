import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { RiderLifecycleAction } from '@/lib/marketplace/trip-rules';

const ALLOWED_ACTIONS = new Set<RiderLifecycleAction>([
  'en_route',
  'arrived',
  'start_trip',
  'complete_trip',
  'cancel',
]);

/**
 * POST /api/rider/requests/[requestId]/lifecycle
 * Advances the matched rider's trip lifecycle strictly in sequence:
 *   agreed -> en_route -> arrived -> start_trip -> complete_trip
 * Pre-pickup cancellation requires a written reason and is blocked once in_progress.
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
      { error: 'Invalid lifecycle payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const action = input.action as RiderLifecycleAction;
  if (!ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json(
      {
        error:
          'Action must be en_route, arrived, start_trip, complete_trip, or cancel.',
      },
      { status: 400 }
    );
  }

  const reason =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim().slice(0, 300)
      : null;

  if (action === 'cancel' && (!reason || reason.length < 3)) {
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
    p_action: action,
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

  const ride = Array.isArray(data) ? data[0] : data;
  return NextResponse.json({ action, ride }, { status: 200 });
}
