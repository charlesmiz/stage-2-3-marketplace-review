const PLACEHOLDER_MARKERS = [
  'your-project-ref',
  'your-supabase-anon-public-key',
  'your-supabase-service-role-secret-key',
  'replace-with-a-64-char',
  'MY_',
];

export function isConfiguredEnvValue(value: string | undefined): value is string {
  if (!value || value.trim().length === 0) {
    return false;
  }
  return !PLACEHOLDER_MARKERS.some((marker) => value.includes(marker));
}

export interface PublicSupabaseEnv {
  url: string;
  anonKey: string;
  appUrl: string;
  isConfigured: boolean;
}

/**
 * Public/Edge-safe environment loader. Contains ONLY NEXT_PUBLIC_* values.
 */
export function getPublicSupabaseEnv(): PublicSupabaseEnv {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';

  const isConfigured =
    isConfiguredEnvValue(url) && isConfiguredEnvValue(anonKey);

  return {
    url,
    anonKey,
    appUrl,
    isConfigured,
  };
}
