import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  DEFAULT_AUDIT_LOGS_LIMIT,
  MAX_AUDIT_LOGS_LIMIT,
  listAdminAuditLogsWithClient,
} from '@/lib/admin/audit-logs';

/**
 * GET /api/admin/audit-logs
 * Returns append-only administrative audit logs strictly through the verified
 * administrator's RLS session.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireAdminSession();
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const sp = request.nextUrl.searchParams;
  const rawLimit = sp.get('limit');
  const parsedLimit = rawLimit ? Number(rawLimit) : DEFAULT_AUDIT_LOGS_LIMIT;
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(MAX_AUDIT_LOGS_LIMIT, Math.floor(parsedLimit)))
    : DEFAULT_AUDIT_LOGS_LIMIT;

  const search = (sp.get('search') ?? '').slice(0, 120);
  const targetTable = (sp.get('targetTable') ?? '').slice(0, 64);

  const result = await listAdminAuditLogsWithClient(supabase, {
    limit,
    search,
    targetTable,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      entries: result.entries,
      totalCount: result.totalCount,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
