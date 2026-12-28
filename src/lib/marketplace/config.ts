/**
 * Authoritative runtime reader for marketplace operational parameters stored
 * in `public.app_config`.
 *
 * All values are parsed with strict bounds and fall back to safe operational
 * defaults if a row is absent or malformed.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export interface MarketplaceStageDefinition {
  stage: 1 | 2 | 3;
  elapsedSeconds: number;
  radiusMeters: number;
}

export interface MarketplaceConfig {
  riderFreeDurationMinutes: number;
  riderLocationStaleMinutes: number;
  matchingRadiusStagesM: readonly [number, number, number];
  matchingStageIntervalsS: readonly [number, number, number];
  matchingBatchSize: number;
  requestExpirySeconds: number;
  requireFareGuidanceForRequest: boolean;
}

export const DEFAULT_MARKETPLACE_CONFIG: MarketplaceConfig = Object.freeze({
  riderFreeDurationMinutes: 30,
  riderLocationStaleMinutes: 10,
  matchingRadiusStagesM: [1000, 1500, 2000] as const,
  matchingStageIntervalsS: [0, 60, 120] as const,
  matchingBatchSize: 5,
  requestExpirySeconds: 180,
  requireFareGuidanceForRequest: true,
});

export const MARKETPLACE_CONFIG_KEYS = [
  'rider_free_duration_minutes',
  'rider_location_stale_minutes',
  'matching_radius_stages_m',
  'matching_stage_intervals_s',
  'matching_batch_size',
  'request_expiry_seconds',
  'require_fare_guidance_for_request',
] as const;

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  let num: number | null = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    num = Math.trunc(raw);
  } else if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      num = Math.trunc(parsed);
    }
  }
  if (num === null) return fallback;
  return Math.max(min, Math.min(max, num));
}

function parseBooleanValue(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
  }
  return fallback;
}

function parseIncreasingTriple(
  raw: unknown,
  fallback: readonly [number, number, number],
  minValue: number,
  maxValue: number,
  strictlyIncreasing: boolean
): readonly [number, number, number] {
  let candidate: unknown = raw;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return fallback;
    }
  }
  if (!Array.isArray(candidate) || candidate.length !== 3) {
    return fallback;
  }

  const nums = candidate.map((entry) => {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      return Math.trunc(entry);
    }
    if (typeof entry === 'string' && entry.trim().length > 0) {
      const parsed = Number(entry.trim());
      if (Number.isFinite(parsed)) return Math.trunc(parsed);
    }
    return NaN;
  });

  if (nums.some((n) => Number.isNaN(n) || n < minValue || n > maxValue)) {
    return fallback;
  }

  if (strictlyIncreasing) {
    if (!(nums[0] < nums[1] && nums[1] < nums[2])) {
      return fallback;
    }
  } else if (!(nums[0] <= nums[1] && nums[1] <= nums[2])) {
    return fallback;
  }

  return [nums[0], nums[1], nums[2]] as const;
}

/**
 * Parses rows from `public.app_config` into a validated, bounded MarketplaceConfig.
 */
export function parseMarketplaceConfig(
  rows: readonly { key: string; value: unknown }[] | null | undefined
): MarketplaceConfig {
  const map = new Map<string, unknown>();
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && typeof row.key === 'string') {
        map.set(row.key, row.value);
      }
    }
  }

  const riderFreeDurationMinutes = parseBoundedInt(
    map.get('rider_free_duration_minutes'),
    DEFAULT_MARKETPLACE_CONFIG.riderFreeDurationMinutes,
    5,
    120
  );

  const riderLocationStaleMinutes = parseBoundedInt(
    map.get('rider_location_stale_minutes'),
    DEFAULT_MARKETPLACE_CONFIG.riderLocationStaleMinutes,
    2,
    60
  );

  const matchingRadiusStagesM = parseIncreasingTriple(
    map.get('matching_radius_stages_m'),
    DEFAULT_MARKETPLACE_CONFIG.matchingRadiusStagesM,
    100,
    25000,
    false
  );

  const requestExpirySeconds = parseBoundedInt(
    map.get('request_expiry_seconds'),
    DEFAULT_MARKETPLACE_CONFIG.requestExpirySeconds,
    60,
    1800
  );

  const parsedIntervals = parseIncreasingTriple(
    map.get('matching_stage_intervals_s'),
    DEFAULT_MARKETPLACE_CONFIG.matchingStageIntervalsS,
    0,
    requestExpirySeconds - 1,
    true
  );

  const matchingStageIntervalsS: readonly [number, number, number] =
    parsedIntervals[2] < requestExpirySeconds
      ? parsedIntervals
      : DEFAULT_MARKETPLACE_CONFIG.matchingStageIntervalsS;

  const matchingBatchSize = parseBoundedInt(
    map.get('matching_batch_size'),
    DEFAULT_MARKETPLACE_CONFIG.matchingBatchSize,
    1,
    20
  );

  const requireFareGuidanceForRequest = parseBooleanValue(
    map.get('require_fare_guidance_for_request'),
    DEFAULT_MARKETPLACE_CONFIG.requireFareGuidanceForRequest
  );

  return {
    riderFreeDurationMinutes,
    riderLocationStaleMinutes,
    matchingRadiusStagesM,
    matchingStageIntervalsS,
    matchingBatchSize,
    requestExpirySeconds,
    requireFareGuidanceForRequest,
  };
}

export function buildMatchingStageSchedule(
  config: MarketplaceConfig = DEFAULT_MARKETPLACE_CONFIG
): readonly MarketplaceStageDefinition[] {
  return [
    {
      stage: 1,
      elapsedSeconds: config.matchingStageIntervalsS[0],
      radiusMeters: config.matchingRadiusStagesM[0],
    },
    {
      stage: 2,
      elapsedSeconds: config.matchingStageIntervalsS[1],
      radiusMeters: config.matchingRadiusStagesM[1],
    },
    {
      stage: 3,
      elapsedSeconds: config.matchingStageIntervalsS[2],
      radiusMeters: config.matchingRadiusStagesM[2],
    },
  ];
}

/**
 * Loads the authoritative operational marketplace configuration from `public.app_config`.
 * Falls back cleanly to DEFAULT_MARKETPLACE_CONFIG if a read fails or keys are absent.
 */
export async function loadAuthoritativeMarketplaceConfig(
  supabase: SupabaseClient
): Promise<MarketplaceConfig> {
  const { data, error } = await supabase
    .from('app_config')
    .select('key, value')
    .in('key', [...MARKETPLACE_CONFIG_KEYS]);

  if (error || !Array.isArray(data)) {
    return DEFAULT_MARKETPLACE_CONFIG;
  }

  return parseMarketplaceConfig(data as Array<{ key: string; value: unknown }>);
}
