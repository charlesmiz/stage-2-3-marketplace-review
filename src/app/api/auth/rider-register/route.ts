import { NextResponse, type NextRequest } from 'next/server';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { submitRiderApplicationWithClient } from '@/lib/rider/application';

/**
 * Authenticated public rider application submission endpoint (Migration 0011).
 *
 * Replaces legacy invitation-only registration while preserving the route path.
 * Executes `public.submit_rider_application(...)` strictly under the caller's
 * session-bound Supabase client (NEVER service_role, NEVER direct table inserts).
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.', code: 'invalid_origin' },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON body.', code: 'malformed_json' },
      { status: 400 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      {
        error: 'Authentication service is not configured in this environment.',
        code: 'db_not_configured',
        dbConfigured: false,
      },
      { status: 503 }
    );
  }

  try {
    const result = await submitRiderApplicationWithClient(supabase, rawBody);

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        submitted: true,
        application: result.application,
        message: result.message,
      },
      { status: result.status }
    );
  } catch {
    return NextResponse.json(
      {
        error: 'Unable to submit your rider application right now. Please try again later.',
        code: 'unexpected_error',
      },
      { status: 500 }
    );
  }
}
