import { NextResponse, type NextRequest } from 'next/server';
import { getServerAuthContext } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * POST /api/rides/[requestId]/feedback
 * Submits completed-trip feedback authored by either the ride's customer or
 * the matched rider. Protected by RLS + `validate_feedback_insert` trigger +
 * unique `(ride_request_id, author_role)` index.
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

  const auth = await getServerAuthContext();
  if (!auth.dbConfigured) {
    return NextResponse.json(
      { error: 'Service is not configured.' },
      { status: 503 }
    );
  }
  if (!auth.isAuthenticated || !auth.profile) {
    return NextResponse.json(
      { error: 'Authentication is required to submit trip feedback.' },
      { status: 401 }
    );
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
      { error: 'Invalid feedback payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const rating = Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json(
      { error: 'Rating must be a whole number between 1 and 5.' },
      { status: 400 }
    );
  }

  const comment =
    typeof input.comment === 'string' && input.comment.trim()
      ? input.comment.trim().slice(0, 600)
      : null;

  const { requestId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  if (auth.profile.role === 'customer') {
    const { data: customer } = await supabase
      .from('customers')
      .select('id')
      .eq('profile_id', auth.profile.id)
      .maybeSingle();

    if (!customer) {
      return NextResponse.json(
        { error: 'Customer profile not found.' },
        { status: 403 }
      );
    }

    const { data, error } = await supabase
      .from('feedback')
      .insert({
        ride_request_id: requestId,
        author_role: 'customer',
        author_customer_id: customer.id,
        author_user_id: null,
        subject_type: 'rider',
        rating,
        comment,
      })
      .select('id, rating, comment, created_at')
      .single();

    if (error) {
      const status =
        error.code === '23505'
          ? 409
          : error.code === '42501'
            ? 403
            : 400;
      return NextResponse.json(
        {
          error:
            error.code === '23505'
              ? 'You have already submitted feedback for this completed ride.'
              : error.message,
        },
        { status }
      );
    }

    return NextResponse.json({ feedback: data }, { status: 201 });
  }

  if (auth.profile.role === 'rider' && !auth.isAnonymous) {
    const { data, error } = await supabase
      .from('feedback')
      .insert({
        ride_request_id: requestId,
        author_role: 'rider',
        author_customer_id: null,
        author_user_id: auth.profile.id,
        subject_type: 'trip',
        rating,
        comment,
      })
      .select('id, rating, comment, created_at')
      .single();

    if (error) {
      const status =
        error.code === '23505'
          ? 409
          : error.code === '42501'
            ? 403
            : 400;
      return NextResponse.json(
        {
          error:
            error.code === '23505'
              ? 'You have already submitted feedback for this completed trip.'
              : error.message,
        },
        { status }
      );
    }

    return NextResponse.json({ feedback: data }, { status: 201 });
  }

  return NextResponse.json(
    { error: 'Only ride participants may submit trip feedback.' },
    { status: 403 }
  );
}
