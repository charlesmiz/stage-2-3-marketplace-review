import type {
  AppRole,
  RideRequestStatus,
  TripProblemCategory,
} from '@/types/database';

export type RiderLifecycleAction =
  | 'en_route'
  | 'arrived'
  | 'start_trip'
  | 'complete_trip'
  | 'cancel';

export const ALLOWED_PROBLEM_CATEGORIES: readonly TripProblemCategory[] = [
  'safety_concern',
  'fare_dispute',
  'pickup_issue',
  'route_issue',
  'rider_no_show',
  'customer_no_show',
  'stuck_trip',
  'other',
] as const;

export function canCustomerCancelRide(status: RideRequestStatus): boolean {
  return (
    status === 'draft' ||
    status === 'open' ||
    status === 'negotiating' ||
    status === 'agreed' ||
    status === 'rider_en_route'
  );
}

export function canRiderCancelRide(status: RideRequestStatus): boolean {
  return status === 'agreed' || status === 'rider_en_route';
}

export function validateLifecycleAction(params: {
  actorRole: Extract<AppRole, 'customer' | 'rider'>;
  currentStatus: RideRequestStatus;
  arrivedAt: string | null;
  action: RiderLifecycleAction;
  reason?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const { actorRole, currentStatus, arrivedAt, action } = params;

  if (action === 'cancel') {
    if (currentStatus === 'in_progress') {
      return {
        ok: false,
        error:
          'Ordinary cancellation is blocked once a trip is in progress. Submit a problem report for administrator review.',
      };
    }

    const allowed =
      actorRole === 'customer'
        ? canCustomerCancelRide(currentStatus)
        : canRiderCancelRide(currentStatus);

    if (!allowed) {
      return {
        ok: false,
        error: `Cannot cancel a ride in "${currentStatus}" status.`,
      };
    }

    const cleanReason = (params.reason ?? '').trim();
    if (cleanReason.length < 3) {
      return {
        ok: false,
        error: 'Please provide a brief cancellation reason.',
      };
    }
    return { ok: true };
  }

  if (actorRole !== 'rider') {
    return {
      ok: false,
      error: 'Only the matched rider may advance trip execution steps.',
    };
  }

  if (action === 'en_route') {
    if (currentStatus !== 'agreed') {
      return {
        ok: false,
        error: 'Ride must be in agreed status before heading to pickup.',
      };
    }
    return { ok: true };
  }

  if (action === 'arrived') {
    if (currentStatus !== 'agreed' && currentStatus !== 'rider_en_route') {
      return {
        ok: false,
        error: 'Arrival can only be marked while agreed or heading to pickup.',
      };
    }
    return { ok: true };
  }

  if (action === 'start_trip') {
    if (currentStatus !== 'rider_en_route' || !arrivedAt) {
      return {
        ok: false,
        error: 'Mark arrival at pickup before starting the trip.',
      };
    }
    return { ok: true };
  }

  if (action === 'complete_trip') {
    if (currentStatus !== 'in_progress') {
      return {
        ok: false,
        error: 'Only an in-progress trip can be marked completed.',
      };
    }
    return { ok: true };
  }

  return { ok: false, error: 'Unsupported lifecycle action.' };
}

export function canSubmitFeedback(status: RideRequestStatus): boolean {
  return status === 'completed';
}

export function canSubmitProblemReport(status: RideRequestStatus): boolean {
  return (
    status === 'agreed' ||
    status === 'rider_en_route' ||
    status === 'in_progress' ||
    status === 'completed' ||
    status === 'cancelled' ||
    status === 'expired'
  );
}

export function validateProblemReportPayload(params: {
  category: unknown;
  description: unknown;
}):
  | { ok: true; category: TripProblemCategory; description: string }
  | { ok: false; error: string } {
  if (
    typeof params.category !== 'string' ||
    !ALLOWED_PROBLEM_CATEGORIES.includes(params.category as TripProblemCategory)
  ) {
    return { ok: false, error: 'Select a valid problem category.' };
  }

  const description =
    typeof params.description === 'string' ? params.description.trim() : '';
  if (description.length < 5 || description.length > 1000) {
    return {
      ok: false,
      error: 'Problem description must be between 5 and 1,000 characters.',
    };
  }

  return {
    ok: true,
    category: params.category as TripProblemCategory,
    description,
  };
}
