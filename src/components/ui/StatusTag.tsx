import type { ReactNode } from 'react';

export type StatusTagTone = 'success' | 'warning' | 'danger' | 'navy' | 'neutral';

interface StatusTagProps {
  tone?: StatusTagTone;
  children: ReactNode;
  icon?: ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<StatusTagTone, string> = {
  success:
    'bg-status-success-soft text-status-success border-status-success-border',
  warning:
    'bg-status-warning-soft text-status-warning border-status-warning-border',
  danger:
    'bg-status-danger-soft text-status-danger border-status-danger-border',
  navy: 'bg-brand-navy-soft text-brand-navy border-brand-navy-border',
  neutral: 'bg-canvas text-ink-muted border-hairline',
};

/**
 * Restrained operational state label strictly reserved for functional ride,
 * availability, verification, or directional pricing states.
 */
export function StatusTag({
  tone = 'neutral',
  children,
  icon,
  className = '',
}: StatusTagProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide whitespace-nowrap shrink-0 ${TONE_CLASSES[tone]} ${className}`}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      <span>{children}</span>
    </span>
  );
}
