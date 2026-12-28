import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { syncRiderContactVerificationWithClient } from '@/lib/rider/application';

const emptyBodySchema = z.object({}).strict();

/**
 * Protected rider contact-verification synchronization endpoint.
 * Calls `public.sync_rider_contact_verification()` using the caller's ordinary
 * session-bound Supabase client (NEVER service_role, NEVER client timestamps).
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.', code: 'invalid_origin' },
      { status: 403 }
    );
  }

  try {
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      const json = JSON.parse(rawText);
      const parsed = emptyBodySchema.safeParse(json);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              'Client-supplied verification timestamps or claims are not permitted.',
            code: 'unrecognized_fields',
          },
          { status: 400 }
        );
      }
    }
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
    const result = await syncRiderContactVerificationWithClient(supabase);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        synced: true,
        contact: result.contact,
      },
      { status: result.status }
    );
  } catch {
    return NextResponse.json(
      {
        error: 'Unable to synchronize contact verification right now.',
        code: 'unexpected_error',
      },
      { status: 500 }
    );
  }
}
