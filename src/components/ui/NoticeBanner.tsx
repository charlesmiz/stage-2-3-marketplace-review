import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

export type NoticeTone = 'success' | 'warning' | 'danger' | 'info' | 'navy';

interface NoticeBannerProps {
  tone: NoticeTone;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

const TONE_STYLES: Record<
  NoticeTone,
  { container: string; iconClass: string; titleClass: string; Icon: typeof Info }
> = {
  success: {
    container: 'bg-status-success-soft border-status-success-border text-ink',
    iconClass: 'text-status-success',
    titleClass: 'text-status-success',
    Icon: CheckCircle2,
  },
  warning: {
    container: 'bg-status-warning-soft border-status-warning-border text-ink',
    iconClass: 'text-status-warning',
    titleClass: 'text-status-warning',
    Icon: AlertTriangle,
  },
  danger: {
    container: 'bg-status-danger-soft border-status-danger-border text-ink',
    iconClass: 'text-status-danger',
    titleClass: 'text-status-danger',
    Icon: AlertCircle,
  },
  info: {
    container: 'bg-canvas border-hairline text-ink',
    iconClass: 'text-brand-navy',
    titleClass: 'text-brand-navy',
    Icon: Info,
  },
  navy: {
    container: 'bg-brand-navy-soft border-brand-navy-border text-ink',
    iconClass: 'text-brand-navy',
    titleClass: 'text-brand-navy',
    Icon: Info,
  },
};

export function NoticeBanner({
  tone,
  title,
  children,
  action,
  className = '',
}: NoticeBannerProps) {
  const { container, iconClass, titleClass, Icon } = TONE_STYLES[tone];

  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`rounded-xl border p-3.5 sm:p-4 ${container} ${className}`}
    >
      <div className="flex items-start gap-3">
        <Icon
          className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-1 text-xs leading-relaxed sm:text-sm">
          {title && <p className={`font-semibold ${titleClass}`}>{title}</p>}
          <div className="text-ink-muted">{children}</div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </div>
  );
}
