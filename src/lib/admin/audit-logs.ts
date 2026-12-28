import type { SupabaseClient } from '@supabase/supabase-js';
import type { AdminAuditLogRecord, ProfileRecord } from '@/types/database';
import type { AdminAuditRow } from '@/components/admin/types';

export const DEFAULT_AUDIT_LOGS_LIMIT = 100;
export const MAX_AUDIT_LOGS_LIMIT = 200;

export interface AdminAuditLogsResult {
  ok: true;
  entries: AdminAuditRow[];
  totalCount: number;
}

export interface AdminAuditLogsError {
  ok: false;
  status: number;
  error: string;
}

function formatFallbackAdminLabel(adminUserId: string): string {
  return `Admin (${adminUserId.slice(0, 8)})`;
}

/**
 * Loads append-only administrative audit logs strictly through the verified
 * administrator's session-bound Supabase client (RLS enforced; zero service_role).
 */
export async function listAdminAuditLogsWithClient(
  supabase: SupabaseClient,
  options?: {
    limit?: number;
    search?: string;
    targetTable?: string;
  }
): Promise<AdminAuditLogsResult | AdminAuditLogsError> {
  const rawLimit = options?.limit ?? DEFAULT_AUDIT_LOGS_LIMIT;
  const limit = Math.max(
    1,
    Math.min(
      MAX_AUDIT_LOGS_LIMIT,
      Number.isFinite(rawLimit) ? Math.floor(rawLimit) : DEFAULT_AUDIT_LOGS_LIMIT
    )
  );

  let query = supabase
    .from('admin_audit_logs')
    .select(
      'id, admin_user_id, action, target_table, target_id, before_state, after_state, reason, created_at',
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  const cleanTargetTable = options?.targetTable?.trim();
  if (cleanTargetTable && cleanTargetTable !== 'all') {
    query = query.eq('target_table', cleanTargetTable);
  }

  const { data, count, error } = await query;

  if (error) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to load administrative audit logs.',
    };
  }

  const rows = (data ?? []) as Pick<
    AdminAuditLogRecord,
    | 'id'
    | 'admin_user_id'
    | 'action'
    | 'target_table'
    | 'target_id'
    | 'before_state'
    | 'after_state'
    | 'reason'
    | 'created_at'
  >[];

  const adminIds = Array.from(
    new Set(rows.map((r) => r.admin_user_id).filter(Boolean))
  );

  const namesById = new Map<string, string>();
  if (adminIds.length > 0) {
    const { data: profilesData } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', adminIds);

    for (const p of (profilesData ?? []) as Pick<
      ProfileRecord,
      'id' | 'full_name'
    >[]) {
      if (p.full_name?.trim()) {
        namesById.set(p.id, p.full_name.trim());
      }
    }
  }

  let entries: AdminAuditRow[] = rows.map((row) => ({
    id: row.id,
    action: row.action,
    targetTable: row.target_table,
    targetId: row.target_id,
    adminLabel:
      namesById.get(row.admin_user_id) ??
      formatFallbackAdminLabel(row.admin_user_id),
    reason: row.reason,
    beforeState:
      row.before_state && typeof row.before_state === 'object'
        ? row.before_state
        : null,
    afterState:
      row.after_state && typeof row.after_state === 'object'
        ? row.after_state
        : null,
    createdAt: row.created_at,
  }));

  const search = options?.search?.trim().toLowerCase();
  if (search) {
    entries = entries.filter(
      (entry) =>
        entry.action.toLowerCase().includes(search) ||
        entry.targetTable.toLowerCase().includes(search) ||
        entry.adminLabel.toLowerCase().includes(search) ||
        (entry.reason ?? '').toLowerCase().includes(search) ||
        (entry.targetId ?? '').toLowerCase().includes(search)
    );
  }

  return {
    ok: true,
    entries,
    totalCount: count ?? entries.length,
  };
}
