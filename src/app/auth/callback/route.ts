import { NextResponse, type NextRequest } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';

const FIXED_CALLBACK_DESTINATION = '/rider?application=complete';

/**
 * Supabase Auth PKCE callback for rider email confirmation and Google OAuth.
 * Exchanges the authorization code using SSR cookie handling and ALWAYS redirects
 * to the fixed, same-origin destination `/rider?application=complete`.
 *
 * Never accepts arbitrary redirect targets and never provisions profiles or rider records.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const authErrorParam = url.searchParams.get('error');

  const destination = new URL(FIXED_CALLBACK_DESTINATION, url.origin);

  if (authErrorParam) {
    destination.searchParams.set('auth_error', 'verification_cancelled');
    return NextResponse.redirect(destination);
  }

  if (!code) {
    destination.searchParams.set('auth_error', 'missing_code');
    return NextResponse.redirect(destination);
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    destination.searchParams.set('auth_error', 'service_unavailable');
    return NextResponse.redirect(destination);
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    destination.searchParams.set('auth_error', 'exchange_failed');
    return NextResponse.redirect(destination);
  }

  return NextResponse.redirect(destination);
}
