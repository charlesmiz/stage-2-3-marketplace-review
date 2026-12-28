import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import type { ProfileRecord } from '@/types/database';

const loginSchema = z.union([
  z.object({
    verifyExistingSession: z.literal(true),
    portal: z.enum(['rider', 'admin']),
  }),
  z.object({
    verifyExistingSession: z.literal(false).optional(),
    email: z.string().trim().email(),
    password: z.string().min(8).max(128),
    portal: z.enum(['rider', 'admin']),
  }),
]);

export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  let body: z.infer<typeof loginSchema>;
  try {
    const parsed = loginSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Please provide a valid email address and password (min 8 characters).' },
        { status: 400 }
      );
    }
    body = parsed.data;
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON body.' },
      { status: 400 }
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json(
        {
          error: 'Authentication service is not configured in this environment.',
          dbConfigured: false,
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const isSessionVerifyOnly = body.verifyExistingSession === true;
    const authResult =
      body.verifyExistingSession === true
        ? await supabase.auth.getUser()
        : await supabase.auth.signInWithPassword({
            email: body.email,
            password: body.password,
          });
    const authData = authResult.data;
    const authError = authResult.error;

    if (authError || !authData.user) {
      const isUpstreamFetchFailure =
        authError?.name === 'AuthRetryableFetchError' ||
        authError?.status === 0 ||
        (typeof authError?.status === 'number' && authError.status >= 500);

      if (isUpstreamFetchFailure) {
        return NextResponse.json(
          { error: 'Unable to reach Supabase authentication right now. Please try again shortly.' },
          { status: 502, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      return NextResponse.json(
        {
          error: isSessionVerifyOnly
            ? 'Session could not be verified. Please sign in again.'
            : 'Invalid credentials.',
        },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, role, account_status, full_name')
      .eq('id', authData.user.id)
      .maybeSingle<Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name'>>();

    if (profileError) {
      if (!isSessionVerifyOnly) {
        await supabase.auth.signOut();
      }
      return NextResponse.json(
        { error: 'Unable to verify account profile for this portal.' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (!profile) {
      // Scoped rider-application exception: an authenticated non-anonymous applicant
      // who has not yet submitted `submit_rider_application()` may continue to `/rider`
      // to complete their application without gaining operational access.
      if (body.portal === 'rider' && !Boolean(authData.user.is_anonymous)) {
        return NextResponse.json(
          {
            authenticated: true,
            needsApplicationCompletion: true,
            profile: null,
            email: authData.user.email ?? null,
            emailVerified: Boolean(authData.user.email_confirmed_at),
          },
          { headers: { 'Cache-Control': 'no-store' } }
        );
      }

      if (!isSessionVerifyOnly) {
        await supabase.auth.signOut();
      }
      return NextResponse.json(
        { error: 'Account profile is not provisioned for this portal.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (profile.account_status !== 'active' || profile.role !== body.portal) {
      if (!isSessionVerifyOnly) {
        await supabase.auth.signOut();
      }
      return NextResponse.json(
        { error: 'Access denied for this portal.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        authenticated: true,
        needsApplicationCompletion: false,
        profile: {
          id: profile.id,
          role: profile.role,
          fullName: profile.full_name,
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[auth/login] Unexpected error during sign-in:', err);
    return NextResponse.json(
      { error: 'Authentication server encountered an unexpected error. Please try again.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
