import { NextResponse } from 'next/server';
import { getServerAuthContext } from '@/lib/auth/server-auth';

export async function GET() {
  try {
    const context = await getServerAuthContext();
    if (!context.dbConfigured) {
      return NextResponse.json(
        {
          authenticated: false,
          dbConfigured: false,
          profile: null,
          rider: null,
        },
        { status: 503 }
      );
    }

    if (!context.isAuthenticated) {
      return NextResponse.json({
        authenticated: false,
        dbConfigured: true,
        canCompleteRiderApplication: false,
        email: null,
        emailVerified: false,
        profile: null,
        rider: null,
      });
    }

    if (!context.profile) {
      return NextResponse.json({
        authenticated: true,
        dbConfigured: true,
        isAnonymous: context.isAnonymous,
        canCompleteRiderApplication: !context.isAnonymous,
        email: context.email,
        emailVerified: context.emailVerified,
        profile: null,
        rider: null,
      });
    }

    return NextResponse.json({
      authenticated: true,
      dbConfigured: true,
      isAnonymous: context.isAnonymous,
      canCompleteRiderApplication: false,
      email: context.email,
      emailVerified: context.emailVerified,
      profile: {
        id: context.profile.id,
        role: context.profile.role,
        accountStatus: context.profile.account_status,
        fullName: context.profile.full_name,
      },
      rider: context.rider
        ? {
            approvalStatus: context.rider.approval_status,
            verificationStatus: context.rider.verification_status,
            contactVerificationChannel: context.rider.contact_verification_channel,
            legacyVerificationReviewRequired:
              context.rider.legacy_verification_review_required,
            registrationSource: context.rider.registration_source,
            applicationSubmittedAt: context.rider.application_submitted_at,
            rejectionReason: context.rider.rejection_reason,
            pilotAreaCode: context.rider.pilot_area_code,
            vehicleType: context.rider.vehicle_type,
            isOnline: context.rider.is_online,
          }
        : null,
    });
  } catch {
    return NextResponse.json(
      { error: 'Unable to verify authentication session.' },
      { status: 500 }
    );
  }
}
