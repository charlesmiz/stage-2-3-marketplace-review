import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

export type SemanticTone = 'success' | 'warning' | 'danger' | 'neutral';

interface StatusIndicatorProps {
  tone: SemanticTone;
  label: string;
  detail?: string;
}

const TONE_CONFIG: Record<
  SemanticTone,
  { textClass: string; Icon: typeof CheckCircle2 }
> = {
  success: {
    textClass: 'text-status-success',
    Icon: CheckCircle2,
  },
  warning: {
    textClass: 'text-status-warning',
    Icon: AlertTriangle,
  },
  danger: {
    textClass: 'text-status-danger',
    Icon: AlertCircle,
  },
  neutral: {
    textClass: 'text-brand-navy',
    Icon: Info,
  },
};

/**
 * Accessible status indicator: pairs semantic color with an explicit icon and plain text
 * (never hue-only and never enclosed in decorative pill capsules).
 */
export function StatusIndicator({ tone, label, detail }: StatusIndicatorProps) {
  const { textClass, Icon } = TONE_CONFIG[tone];

  return (
    <div className="inline-flex items-start gap-2 text-sm">
      <Icon
        className={`mt-0.5 h-4 w-4 shrink-0 ${textClass}`}
        aria-hidden="true"
      />
      <span className="leading-snug">
        <strong className={`font-semibold ${textClass}`}>{label}</strong>
        {detail && <span className="text-ink-muted"> — {detail}</span>}
      </span>
    </div>
  );
}
