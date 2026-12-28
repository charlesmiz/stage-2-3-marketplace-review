import { NextResponse, type NextRequest } from 'next/server';
import type { z } from 'zod';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import {
  customerSessionRequestSchema,
  getVerifiedCustomerSession,
  signOutCustomerSession,
  startOrReuseAnonymousCustomerSession,
} from '@/lib/auth/customer-session';

export async function GET() {
  try {
    const result = await getVerifiedCustomerSession();
    if (!result.dbConfigured) {
      return NextResponse.json(
        {
          authenticated: false,
          dbConfigured: false,
          message:
            'Authentication service is not configured in this environment yet.',
        },
        { status: 503 }
      );
    }

    if (!result.session) {
      return NextResponse.json({
        authenticated: false,
        dbConfigured: true,
        session: null,
      });
    }

    return NextResponse.json({
      authenticated: true,
      dbConfigured: true,
      session: {
        userId: result.session.userId,
        customerId: result.session.customerId,
        isAnonymous: result.session.isAnonymous,
        displayName: result.session.displayName,
        contactPhone: result.session.contactPhone,
        phoneVerified: result.session.phoneVerified,
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Unable to verify customer session.' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  let parsedBody: z.infer<typeof customerSessionRequestSchema> = {};
  try {
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      const json = JSON.parse(rawText);
      const parsed = customerSessionRequestSchema.safeParse(json);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              'Invalid customer session payload. Unrecognized identity or role fields are rejected.',
          },
          { status: 400 }
        );
      }
      parsedBody = parsed.data;
    }
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON body.' },
      { status: 400 }
    );
  }

  try {
    const result = await startOrReuseAnonymousCustomerSession({
      displayName: parsedBody.displayName,
      contactPhone: parsedBody.contactPhone,
      captchaToken: parsedBody.captchaToken,
    });

    if (!result.dbConfigured) {
      return NextResponse.json(
        {
          error:
            result.errorMessage ??
            'Authentication service is not configured in this environment yet.',
          dbConfigured: false,
        },
        { status: 503 }
      );
    }

    if (!result.session) {
      return NextResponse.json(
        {
          error: result.errorMessage ?? 'Unable to initialize guest session.',
          code: result.errorCode ?? 'session_error',
        },
        { status: result.errorStatus ?? 403 }
      );
    }

    return NextResponse.json(
      {
        authenticated: true,
        dbConfigured: true,
        reused: Boolean(result.reused),
        session: {
          userId: result.session.userId,
          customerId: result.session.customerId,
          isAnonymous: result.session.isAnonymous,
          displayName: result.session.displayName,
          contactPhone: result.session.contactPhone,
          phoneVerified: result.session.phoneVerified,
        },
      },
      { status: result.reused ? 200 : 201 }
    );
  } catch {
    return NextResponse.json(
      { error: 'Failed to initialize customer session.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  await signOutCustomerSession();
  return NextResponse.json({ signedOut: true });
}
