'use client';

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';

export interface CustomerRealtimeSubscriptionConfig {
  channelName: string;
  table: 'ride_requests' | 'offers';
  filter: string;
}

export interface CustomerRealtimeContext {
  authenticatedUserId: string;
  verifiedCustomerId: string;
  isAnonymous: boolean;
}

/**
 * Builds a strictly scoped Postgres Changes filter for an authenticated customer.
 * Rejects any attempt to subscribe with a forged or mismatched customer_id.
 */
export function buildCustomerRideRequestsRealtimeConfig(
  context: CustomerRealtimeContext,
  requestedCustomerId: string
): CustomerRealtimeSubscriptionConfig {
  if (!context.authenticatedUserId || !context.verifiedCustomerId) {
    throw new Error('Authenticated Supabase session is required for Realtime subscriptions.');
  }
  if (context.verifiedCustomerId !== requestedCustomerId) {
    throw new Error('Forged or mismatched customer_id rejected for Realtime subscription.');
  }
  return {
    channelName: `customer-requests:${context.verifiedCustomerId}`,
    table: 'ride_requests',
    filter: `customer_id=eq.${context.verifiedCustomerId}`,
  };
}

/**
 * Builds a strictly scoped Postgres Changes filter for offers on a customer-owned ride request.
 * PostgreSQL RLS (`offers_customer_select_own_requests`) independently enforces ownership on
 * every Realtime payload using the caller's authenticated Supabase JWT.
 */
export function buildCustomerOffersRealtimeConfig(
  context: CustomerRealtimeContext,
  rideRequestId: string
): CustomerRealtimeSubscriptionConfig {
  if (!context.authenticatedUserId || !context.verifiedCustomerId) {
    throw new Error('Authenticated Supabase session is required for Realtime subscriptions.');
  }
  if (!rideRequestId || rideRequestId.trim().length === 0) {
    throw new Error('Valid ride_request_id is required for offers Realtime subscription.');
  }
  return {
    channelName: `customer-offers:${context.verifiedCustomerId}:${rideRequestId}`,
    table: 'offers',
    filter: `ride_request_id=eq.${rideRequestId}`,
  };
}

/**
 * Subscribes an anonymous/authenticated customer to their own ride request updates
 * using the browser Supabase client and the user's authenticated Supabase JWT.
 * Never uses service_role; RLS enforces row authorization on every event.
 */
export async function subscribeToCustomerRideRequests(params: {
  verifiedCustomerId: string;
  onEvent: (payload: unknown) => void;
  client?: SupabaseClient | null;
}): Promise<RealtimeChannel | null> {
  const supabase = params.client ?? getSupabaseBrowserClient();
  if (!supabase) {
    return null;
  }

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new Error('Cannot open customer Realtime channel without an authenticated Supabase session.');
  }

  const config = buildCustomerRideRequestsRealtimeConfig(
    {
      authenticatedUserId: user.id,
      verifiedCustomerId: params.verifiedCustomerId,
      isAnonymous: Boolean(user.is_anonymous),
    },
    params.verifiedCustomerId
  );

  return supabase
    .channel(config.channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: config.table,
        filter: config.filter,
      },
      params.onEvent
    )
    .subscribe();
}

/**
 * Subscribes an anonymous/authenticated customer to offers on one of their own ride requests
 * using their authenticated Supabase JWT and PostgreSQL RLS enforcement.
 */
export async function subscribeToCustomerOffers(params: {
  verifiedCustomerId: string;
  rideRequestId: string;
  onEvent: (payload: unknown) => void;
  client?: SupabaseClient | null;
}): Promise<RealtimeChannel | null> {
  const supabase = params.client ?? getSupabaseBrowserClient();
  if (!supabase) {
    return null;
  }

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new Error('Cannot open offers Realtime channel without an authenticated Supabase session.');
  }

  const config = buildCustomerOffersRealtimeConfig(
    {
      authenticatedUserId: user.id,
      verifiedCustomerId: params.verifiedCustomerId,
      isAnonymous: Boolean(user.is_anonymous),
    },
    params.rideRequestId
  );

  return supabase
    .channel(config.channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: config.table,
        filter: config.filter,
      },
      params.onEvent
    )
    .subscribe();
}
