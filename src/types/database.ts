export type AppRole = 'customer' | 'rider' | 'admin';
export type AccountStatus = 'active' | 'suspended' | 'deactivated';
export type RiderApprovalStatus =
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'suspended';
export type RiderRegistrationSource =
  | 'public_self_registration'
  | 'admin_invitation';
export type RiderContactVerificationChannel =
  | 'none'
  | 'email'
  | 'phone'
  | 'google';
export type RiderVerificationStatus =
  | 'pending_review'
  | 'verified'
  | 'rejected';
export type RiderHistoryActorType = 'rider' | 'admin' | 'system';
export type RiderVerificationEventType =
  | 'legacy_migrated'
  | 'application_submitted'
  | 'application_updated'
  | 'contact_verified'
  | 'identity_verified'
  | 'eligibility_verified'
  | 'verification_completed'
  | 'verification_rejected'
  | 'rider_approved'
  | 'application_rejected'
  | 'application_reopened'
  | 'rider_suspended'
  | 'rider_reinstated';
export type InvitationStatus = 'pending' | 'redeemed' | 'revoked' | 'expired';
export type RideRequestStatus =
  | 'draft'
  | 'open'
  | 'negotiating'
  | 'agreed'
  | 'rider_en_route'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'expired';
export type OfferStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'countered'
  | 'withdrawn'
  | 'expired';
export type OfferActorType = 'customer' | 'rider';
export type NotificationStatus =
  | 'queued'
  | 'sent'
  | 'viewed'
  | 'responded'
  | 'expired';
export type FeedbackSubjectType = 'rider' | 'customer' | 'trip' | 'app';

export interface ProfileRecord {
  id: string;
  role: AppRole;
  account_status: AccountStatus;
  full_name: string;
  phone: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvitationRecord {
  id: string;
  token_hash: string;
  code_prefix: string;
  invited_full_name: string | null;
  invited_phone: string;
  invited_email: string | null;
  pilot_area_code: string;
  status: InvitationStatus;
  issued_by_admin_id: string;
  redeemed_by_user_id: string | null;
  notes: string | null;
  expires_at: string;
  redeemed_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export type RiderAvailabilityStatus = 'offline' | 'free' | 'busy';
export type OfferKind = 'accept_original' | 'counteroffer' | 'customer_proposal';
export type TripProblemReportStatus = 'open' | 'reviewing' | 'resolved';
export type TripProblemCategory =
  | 'safety_concern'
  | 'fare_dispute'
  | 'pickup_issue'
  | 'route_issue'
  | 'rider_no_show'
  | 'customer_no_show'
  | 'stuck_trip'
  | 'other';

export interface RiderRecord {
  profile_id: string;
  invitation_id: string | null;
  registration_source: RiderRegistrationSource;
  approval_status: RiderApprovalStatus;
  approved_by_admin_id: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  pilot_area_code: string;
  vehicle_type: 'okada';
  plate_number: string | null;
  bike_model: string | null;
  bike_color: string | null;
  availability_status: RiderAvailabilityStatus;
  is_online: boolean;
  free_expires_at: string | null;
  current_latitude: number | null;
  current_longitude: number | null;
  location_accuracy_m: number | null;
  location_updated_at: string | null;
  location_zone_id: string | null;
  requires_fresh_location_for_free: boolean;
  last_seen_at: string | null;
  contact_verification_channel: RiderContactVerificationChannel;
  email_verified_at: string | null;
  phone_verified_at: string | null;
  contact_verified_at: string | null;
  verification_status: RiderVerificationStatus;
  identity_verified_at: string | null;
  eligibility_verified_at: string | null;
  verified_by_admin_id: string | null;
  verified_at: string | null;
  verification_notes: string | null;
  application_submitted_at: string;
  legacy_verification_review_required: boolean;
  created_at: string;
  updated_at: string;
}

export interface RiderVerificationHistoryRecord {
  id: string;
  rider_profile_id: string;
  event_type: RiderVerificationEventType;
  actor_type: RiderHistoryActorType;
  actor_user_id: string | null;
  actor_role: AppRole | null;
  previous_verification_status: RiderVerificationStatus | null;
  new_verification_status: RiderVerificationStatus | null;
  previous_approval_status: RiderApprovalStatus | null;
  new_approval_status: RiderApprovalStatus | null;
  reason: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface CustomerRecord {
  id: string;
  profile_id: string | null;
  display_name: string | null;
  contact_phone: string | null;
  phone_verified: boolean;
  is_guest: boolean;
  status: AccountStatus;
  created_at: string;
  updated_at: string;
}

export interface ZoneRecord {
  id: string;
  pilot_area_code: string;
  code: string;
  name: string;
  description: string | null;
  boundary_geojson: Record<string, unknown> | null;
  is_active: boolean;
  created_by_admin_id: string;
  created_at: string;
  updated_at: string;
}

export interface GeoDatasetRecord {
  id: string;
  dataset_key: string;
  dataset_name: string;
  dataset_version: string;
  source_name: string;
  source_url: string | null;
  attribution: string;
  license_or_disclaimer: string;
  last_imported_by_admin_id: string | null;
  last_imported_at: string;
  created_at: string;
  updated_at: string;
}

export interface GeoStateRecord {
  id: string;
  country_code: 'NG';
  state_code: string;
  name: string;
  source_dataset_id: string | null;
  source_identifier: string | null;
  created_at: string;
  updated_at: string;
}

export interface GeoLgaRecord {
  id: string;
  state_id: string;
  lga_code: string;
  name: string;
  source_dataset_id: string | null;
  source_identifier: string | null;
  created_at: string;
  updated_at: string;
}

export interface GeoWardRecord {
  id: string;
  lga_id: string;
  ward_code: string;
  name: string;
  inec_ward_code: string | null;
  boundary_geojson: Record<string, unknown>;
  bbox_min_lng: number | null;
  bbox_min_lat: number | null;
  bbox_max_lng: number | null;
  bbox_max_lat: number | null;
  source_dataset_id: string | null;
  source_identifier: string | null;
  source_properties: Record<string, unknown>;
  imported_by_admin_id: string;
  imported_at: string;
  created_at: string;
  updated_at: string;
}

export interface ZoneWardLinkRecord {
  zone_id: string;
  ward_id: string;
  is_primary: boolean;
  created_by_admin_id: string;
  created_at: string;
}

export interface LandmarkRecord {
  id: string;
  zone_id: string;
  name: string;
  slug: string;
  landmark_type: string;
  address_note: string | null;
  latitude: number;
  longitude: number;
  is_verified: boolean;
  verified_by_admin_id: string | null;
  verified_at: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DirectionalRoutePriceRecord {
  id: string;
  origin_landmark_id: string;
  destination_landmark_id: string;
  currency: 'NGN';
  min_fare_ngn: number;
  recommended_fare_ngn: number;
  max_fare_ngn: number;
  is_active: boolean;
  updated_by_admin_id: string;
  created_at: string;
  updated_at: string;
}

export interface DirectionalZonePriceRecord {
  id: string;
  origin_zone_id: string;
  destination_zone_id: string;
  currency: 'NGN';
  min_fare_ngn: number;
  recommended_fare_ngn: number;
  max_fare_ngn: number;
  is_active: boolean;
  updated_by_admin_id: string;
  created_at: string;
  updated_at: string;
}

export interface RideRequestRecord {
  id: string;
  customer_id: string;
  pilot_area_code: string;
  vehicle_type: 'okada';
  pickup_landmark_id: string | null;
  dropoff_landmark_id: string;
  pickup_zone_id: string;
  dropoff_zone_id: string;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  pickup_accuracy_m: number | null;
  pickup_area_label: string | null;
  pickup_note: string | null;
  dropoff_note: string | null;
  proposed_fare_ngn: number;
  guidance_min_fare_ngn: number | null;
  guidance_recommended_fare_ngn: number | null;
  guidance_max_fare_ngn: number | null;
  agreed_fare_ngn: number | null;
  status: RideRequestStatus;
  matched_rider_id: string | null;
  customer_agreed_at: string | null;
  rider_agreed_at: string | null;
  search_radius_m: number;
  matching_stage: number;
  last_dispatched_at: string | null;
  rider_en_route_at: string | null;
  arrived_at: string | null;
  trip_started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  expired_at: string | null;
  cancelled_by_role: AppRole | null;
  cancellation_reason: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface OfferRecord {
  id: string;
  ride_request_id: string;
  rider_id: string;
  actor_type: OfferActorType;
  offer_kind: OfferKind;
  proposed_fare_ngn: number;
  note: string | null;
  status: OfferStatus;
  parent_offer_id: string | null;
  idempotency_key: string | null;
  expires_at: string;
  responded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RequestNotificationRecord {
  id: string;
  ride_request_id: string;
  rider_id: string;
  status: NotificationStatus;
  distance_km: number | null;
  matching_stage: number;
  search_radius_m: number;
  sent_at: string | null;
  viewed_at: string | null;
  responded_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface EventRecord {
  id: string;
  ride_request_id: string;
  actor_role: AppRole;
  actor_user_id: string | null;
  actor_customer_id: string | null;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface FeedbackRecord {
  id: string;
  ride_request_id: string;
  author_role: 'customer' | 'rider';
  author_customer_id: string | null;
  author_user_id: string | null;
  subject_type: FeedbackSubjectType;
  rating: number;
  comment: string | null;
  created_at: string;
}

export interface TripProblemReportRecord {
  id: string;
  ride_request_id: string;
  reporter_role: 'customer' | 'rider';
  reporter_customer_id: string | null;
  reporter_user_id: string | null;
  category: TripProblemCategory;
  description: string;
  status: TripProblemReportStatus;
  admin_notes: string | null;
  resolved_by_admin_id: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminAuditLogRecord {
  id: string;
  admin_user_id: string;
  action: string;
  target_table: string;
  target_id: string | null;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  reason: string | null;
  ip_hash: string | null;
  created_at: string;
}

export interface AppConfigRecord {
  key: string;
  value: unknown;
  description: string | null;
  is_public: boolean;
  updated_by_admin_id: string | null;
  created_at: string;
  updated_at: string;
}
