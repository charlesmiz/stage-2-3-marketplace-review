'use client';

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPublicSupabaseEnv } from '@/config/env';

let browserClient: SupabaseClient | null = null;

/**
 * Browser-safe Supabase client using ONLY NEXT_PUBLIC_SUPABASE_URL and
 * NEXT_PUBLIC_SUPABASE_ANON_KEY. Protected by PostgreSQL Row Level Security.
 */
export function getSupabaseBrowserClient(): SupabaseClient | null {
  const env = getPublicSupabaseEnv();
  if (!env.isConfigured) {
    return null;
  }

  if (!browserClient) {
    const isHttps =
      typeof window !== 'undefined' && window.location.protocol === 'https:';
    browserClient = createBrowserClient(env.url, env.anonKey, {
      cookieOptions: isHttps
        ? {
            sameSite: 'none',
            secure: true,
          }
        : undefined,
    });
  }
  return browserClient;
}
