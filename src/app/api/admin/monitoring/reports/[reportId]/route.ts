import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { TripProblemReportStatus } from '@/types/database';

/**
 * PATCH /api/admin/monitoring/reports/[reportId]
 * Atomically updates a trip problem report and inserts an immutable
 * admin_audit_logs record via `public.admin_update_trip_problem_report()`.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ reportId: string }> }
) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireAdminSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Invalid report update payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const status = input.status as TripProblemReportStatus;
  if (status !== 'open' && status !== 'reviewing' && status !== 'resolved') {
    return NextResponse.json(
      { error: 'Report status must be open, reviewing, or resolved.' },
      { status: 400 }
    );
  }

  const adminNotes =
    typeof input.adminNotes === 'string' && input.adminNotes.trim()
      ? input.adminNotes.trim().slice(0, 1000)
      : null;

  const { reportId } = await context.params;
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const { data, error } = await supabase.rpc(
    'admin_update_trip_problem_report',
    {
      p_report_id: reportId,
      p_status: status,
      p_admin_notes: adminNotes,
      p_ip_hash: null,
    }
  );

  if (error) {
    const httpStatus =
      error.code === 'P0002'
        ? 404
        : error.code === '42501'
          ? 403
          : 400;
    return NextResponse.json({ error: error.message }, { status: httpStatus });
  }

  const updated = Array.isArray(data) ? data[0] : data;
  if (!updated) {
    return NextResponse.json(
      { error: 'Unable to update problem report.' },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      report: updated,
      auditLogId: updated.audit_log_id ?? null,
    },
    { status: 200 }
  );
}
