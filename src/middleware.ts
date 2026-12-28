import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getPublicSupabaseEnv } from '@/config/env';

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return response;
  }

  const pathname = request.nextUrl.pathname;
  if (pathname === '/api/auth/login' || pathname === '/api/auth/logout') {
    return response;
  }

  const hasSupabaseCookie = request.cookies
    .getAll()
    .some((cookie) => cookie.name.startsWith('sb-'));
  if (!hasSupabaseCookie) {
    return response;
  }

  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim();
  const isHttps =
    forwardedProto === 'https' || request.nextUrl.protocol === 'https:';

  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        response = NextResponse.next({
          request,
        });
        response.headers.set('X-Content-Type-Options', 'nosniff');
        response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
        const totalCookieBytes = cookiesToSet.reduce(
          (sum, c) => sum + c.name.length + c.value.length + 64,
          0
        );
        if (totalCookieBytes <= 3072) {
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(
              name,
              value,
              isHttps
                ? {
                    ...options,
                    sameSite: 'none',
                    secure: true,
                  }
                : options
            );
          });
        }
      },
    },
  });

  // Trigger session refresh when a Supabase auth cookie exists
  try {
    await supabase.auth.getUser();
  } catch {
    // Allow request to proceed; route-level auth guards enforce session validity authoritatively.
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
