import {
  getPublicSupabaseEnv,
  isConfiguredEnvValue,
  type PublicSupabaseEnv,
} from '@/config/env';

export interface ServerSupabaseEnv extends PublicSupabaseEnv {
  serviceRoleKey: string;
  isServiceRoleConfigured: boolean;
}

/**
 * Server-only environment loader for privileged Supabase service-role credentials.
 * Never import from client components or Edge middleware.
 * Never falls back to ephemeral/generated secrets when required credentials are absent.
 */
export function getServerSupabaseEnv(): ServerSupabaseEnv {
  if (typeof window !== 'undefined') {
    throw new Error(
      'SECURITY_BOUNDARY_VIOLATION: Server environment variables cannot be accessed in browser code.'
    );
  }

  const publicEnv = getPublicSupabaseEnv();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

  return {
    ...publicEnv,
    serviceRoleKey,
    isServiceRoleConfigured:
      publicEnv.isConfigured && isConfiguredEnvValue(serviceRoleKey),
  };
}

/**
 * Fails closed when a genuinely privileged server operation requires service-role credentials.
 */
export function requireServerServiceRoleEnv(): {
  url: string;
  serviceRoleKey: string;
} {
  const env = getServerSupabaseEnv();
  if (!env.isServiceRoleConfigured) {
    throw new Error(
      'Privileged authentication service is not configured in this environment.'
    );
  }
  return {
    url: env.url,
    serviceRoleKey: env.serviceRoleKey,
  };
}

/**
 * Server-only secret used to authenticate scheduled marketplace maintenance
 * requests to /api/cron/marketplace (Vercel Cron or external scheduler).
 */
export function getCronSecret(): string {
  if (typeof window !== 'undefined') {
    throw new Error(
      'SECURITY_BOUNDARY_VIOLATION: CRON_SECRET cannot be accessed in browser code.'
    );
  }
  return (process.env.CRON_SECRET ?? '').trim();
}
