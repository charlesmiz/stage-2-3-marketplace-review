import { NextResponse, type NextRequest } from 'next/server';
import { getServerAuthContext } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { validateProblemReportPayload } from '@/lib/marketplace/trip-rules';

/**
 * POST /api/rides/[requestId]/reports
 * Submits a private safety/operational problem report during an in-progress
 * trip or post-trip. Kept private to the reporter and active administrators.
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
      { error: 'Authentication is required to report a trip problem.' },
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
      { error: 'Invalid problem report payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const validation = validateProblemReportPayload({
    category: input.category,
    description: input.description,
  });
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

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
      .from('trip_problem_reports')
      .insert({
        ride_request_id: requestId,
        reporter_role: 'customer',
        reporter_customer_id: customer.id,
        reporter_user_id: null,
        category: validation.category,
        description: validation.description,
      })
      .select('id, category, status, created_at')
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message },
        { status: error.code === '42501' ? 403 : 400 }
      );
    }

    return NextResponse.json(
      {
        report: data,
        message:
          'Your report has been logged privately for ZOGBEM administrator review.',
      },
      { status: 201 }
    );
  }

  if (auth.profile.role === 'rider' && !auth.isAnonymous) {
    const { data, error } = await supabase
      .from('trip_problem_reports')
      .insert({
        ride_request_id: requestId,
        reporter_role: 'rider',
        reporter_customer_id: null,
        reporter_user_id: auth.profile.id,
        category: validation.category,
        description: validation.description,
      })
      .select('id, category, status, created_at')
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message },
        { status: error.code === '42501' ? 403 : 400 }
      );
    }

    return NextResponse.json(
      {
        report: data,
        message:
          'Your report has been logged privately for ZOGBEM administrator review.',
      },
      { status: 201 }
    );
  }

  return NextResponse.json(
    { error: 'Only ride participants may report trip problems.' },
    { status: 403 }
  );
}
