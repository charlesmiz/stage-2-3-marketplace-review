import type { SupabaseClient } from '@supabase/supabase-js';

export type RiderRealtimeStatus = 'idle' | 'connecting' | 'live' | 'fallback';

export interface RiderRealtimeCallbacks {
  onChange: () => void;
  onStatusChange?: (status: RiderRealtimeStatus) => void;
}

/**
 * Subscribes an approved rider to live changes on their incoming request
 * notifications, matched ride requests, and offers. Automatically signals
 * fallback mode so the caller can rely on polling when Realtime is unavailable.
 */
export function subscribeToRiderMarketplaceUpdates(
  supabase: SupabaseClient,
  riderProfileId: string,
  callbacks: RiderRealtimeCallbacks
): () => void {
  callbacks.onStatusChange?.('connecting');

  const channel = supabase
    .channel(`zogbem:rider:${riderProfileId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'request_notifications',
        filter: `rider_id=eq.${riderProfileId}`,
      },
      () => callbacks.onChange()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'offers',
        filter: `rider_id=eq.${riderProfileId}`,
      },
      () => callbacks.onChange()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'ride_requests',
        filter: `matched_rider_id=eq.${riderProfileId}`,
      },
      () => callbacks.onChange()
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        callbacks.onStatusChange?.('live');
      } else if (
        status === 'CHANNEL_ERROR' ||
        status === 'TIMED_OUT' ||
        status === 'CLOSED'
      ) {
        callbacks.onStatusChange?.('fallback');
      }
    });

  return () => {
    void supabase.removeChannel(channel);
    callbacks.onStatusChange?.('idle');
  };
}
