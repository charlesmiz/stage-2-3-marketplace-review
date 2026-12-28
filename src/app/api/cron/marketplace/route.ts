import { NextResponse, type NextRequest } from 'next/server';
import { getCronSecret } from '@/config/server-env';
import { verifyCronAuthorization } from '@/lib/marketplace/cron-auth';
import { runMarketplaceMaintenance } from '@/lib/marketplace/dispatcher';

async function handleCronRequest(request: NextRequest) {
  const expectedSecret = getCronSecret();
  if (expectedSecret.length < 16) {
    return NextResponse.json(
      {
        error:
          'Scheduled marketplace maintenance is not configured (CRON_SECRET missing).',
      },
      { status: 503 }
    );
  }

  const authHeader = request.headers.get('authorization');
  if (!verifyCronAuthorization(authHeader, expectedSecret)) {
    return NextResponse.json(
      { error: 'Unauthorized scheduled maintenance request.' },
      { status: 401 }
    );
  }

  try {
    const summary = await runMarketplaceMaintenance(new Date());
    return NextResponse.json({ ok: true, summary }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Marketplace maintenance run failed.',
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleCronRequest(request);
}

export async function POST(request: NextRequest) {
  return handleCronRequest(request);
}
