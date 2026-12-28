import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadAdminMonitoringWithClient } from '@/lib/admin/monitoring';

export async function GET(request: NextRequest) {
  const auth = await requireAdminSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status') ?? 'all';
  const search = searchParams.get('search') ?? '';

  const result = await loadAdminMonitoringWithClient(supabase, {
    status,
    search,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status }
    );
  }

  return NextResponse.json(result.monitoring, { status: 200 });
}
