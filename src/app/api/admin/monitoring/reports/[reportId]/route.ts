import { NextResponse, type NextRequest } from 'next/server';
import { requireAdminSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { TripProblemReportStatus } from '@/types/database';

/**
 * PATCH /api/admin/monitoring/reports/[reportId]
 * Updates problem report review status and administrator notes with audit log.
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

  const adminId = auth.context.profile?.id;
  if (!adminId) {
    return NextResponse.json(
      { error: 'Verified administrator profile is required.' },
      { status: 403 }
    );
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

  const { data: existing } = await supabase
    .from('trip_problem_reports')
    .select('id, status, admin_notes')
    .eq('id', reportId)
    .maybeSingle();

  if (!existing) {
    return NextResponse.json(
      { error: 'Problem report not found.' },
      { status: 404 }
    );
  }

  const { data: updated, error } = await supabase
    .from('trip_problem_reports')
    .update({
      status,
      admin_notes: adminNotes,
      resolved_by_admin_id: status === 'resolved' ? adminId : null,
      resolved_at: status === 'resolved' ? new Date().toISOString() : null,
    })
    .eq('id', reportId)
    .select('*')
    .single();

  if (error || !updated) {
    return NextResponse.json(
      { error: error?.message || 'Unable to update problem report.' },
      { status: 400 }
    );
  }

  await supabase.from('admin_audit_logs').insert({
    admin_user_id: adminId,
    action: 'problem_report_updated',
    target_table: 'trip_problem_reports',
    target_id: reportId,
    before_state: { status: existing.status },
    after_state: { status: updated.status },
    reason: adminNotes ?? `Marked report as ${status}.`,
  });

  return NextResponse.json({ report: updated }, { status: 200 });
}
