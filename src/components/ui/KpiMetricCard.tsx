import type { ReactNode } from 'react';

interface KpiMetricCardProps {
  label: string;
  value: string | number;
  detail?: string;
  icon?: ReactNode;
  tone?: 'navy' | 'success' | 'warning' | 'danger';
  className?: string;
}

const VALUE_TONE_CLASS = {
  navy: 'text-brand-navy',
  success: 'text-status-success',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
};

export function KpiMetricCard({
  label,
  value,
  detail,
  icon,
  tone = 'navy',
  className = '',
}: KpiMetricCardProps) {
  return (
    <div
      className={`rounded-2xl border border-hairline bg-surface p-4 sm:p-5 ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-ink-muted">{label}</p>
        {icon && <div className="shrink-0 text-ink-muted">{icon}</div>}
      </div>
      <p
        className={`mt-2 text-2xl font-bold tracking-tight tabular-nums sm:text-[26px] ${VALUE_TONE_CLASS[tone]}`}
      >
        {value}
      </p>
      {detail && (
        <p className="mt-1 text-xs leading-snug text-ink-muted">{detail}</p>
      )}
    </div>
  );
}
