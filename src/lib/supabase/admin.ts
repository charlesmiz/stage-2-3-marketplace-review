import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getServerSupabaseEnv } from '@/config/server-env';

let cachedAdminClient: SupabaseClient | null = null;

/**
 * Server-only privileged Supabase client using SUPABASE_SERVICE_ROLE_KEY.
 * MUST ONLY be called after server-side role/invitation verification for privileged
 * operations (such as invitation redemption and verified admin workflows).
 * NEVER use for ordinary customer guest sessions or customer data queries.
 */
export function getSupabaseServiceRoleClient(): SupabaseClient | null {
  if (typeof window !== 'undefined') {
    throw new Error(
      'SECURITY_BOUNDARY_VIOLATION: Service-role client cannot be instantiated in browser code.'
    );
  }

  const env = getServerSupabaseEnv();
  if (!env.isServiceRoleConfigured) {
    return null;
  }

  if (!cachedAdminClient) {
    cachedAdminClient = createClient(env.url, env.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
  }

  return cachedAdminClient;
}

export function createSupabaseAdminClient(): SupabaseClient {
  const client = getSupabaseServiceRoleClient();
  if (!client) {
    throw new Error(
      'Supabase service-role client is not configured (missing SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_SUPABASE_URL).'
    );
  }
  return client;
}
