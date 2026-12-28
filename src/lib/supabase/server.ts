import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { getPublicSupabaseEnv } from '@/config/env';

/**
 * Server-side Supabase client bound to the incoming request's auth cookies.
 * Uses the public anon key so all queries run under the authenticated user's RLS context.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient | null> {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const forwardedProto = headerStore.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const originHeader = headerStore.get('origin') ?? '';
  const isHttps =
    forwardedProto === 'https' || originHeader.startsWith('https://');

  return createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(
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
        } catch {
          // Called from a Server Component where setting cookies is disallowed;
          // Next.js middleware refreshes session cookies instead.
        }
      },
    },
  });
}
