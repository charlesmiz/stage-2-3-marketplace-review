'use client';

import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

interface StepProgressHeaderProps {
  step: number;
  totalSteps: number;
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  rightSlot?: ReactNode;
  tone?: 'light' | 'navy' | 'success';
}

export function StepProgressHeader({
  step,
  totalSteps,
  title,
  subtitle,
  onBack,
  backLabel = 'Back',
  rightSlot,
  tone = 'light',
}: StepProgressHeaderProps) {
  const paddedStep = String(step).padStart(2, '0');
  const paddedTotal = String(totalSteps).padStart(2, '0');
  const percent = Math.max(0, Math.min(100, Math.round((step / totalSteps) * 100)));

  const containerClass =
    tone === 'navy'
      ? 'bg-brand-navy text-white border-brand-navy'
      : tone === 'success'
        ? 'bg-status-success text-white border-status-success'
        : 'bg-surface text-ink border-hairline';

  const mutedTextClass = tone === 'light' ? 'text-ink-muted' : 'text-white/80';
  const trackClass = tone === 'light' ? 'bg-hairline' : 'bg-white/20';
  const barClass = tone === 'navy' ? 'bg-brand-amber' : tone === 'success' ? 'bg-white' : 'bg-brand-amber';

  return (
    <div className={`rounded-2xl border p-4 sm:p-5 ${containerClass}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={backLabel}
              className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                tone === 'light'
                  ? 'border border-hairline bg-canvas text-brand-navy hover:bg-hairline/50'
                  : 'border border-white/20 bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <span
            className={`text-xs font-semibold tracking-wider uppercase tabular-nums ${mutedTextClass}`}
          >
            Step {paddedStep} / {paddedTotal}
          </span>
        </div>
        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>

      <div className="mt-3">
        <h2 className="text-lg font-bold tracking-tight text-balance sm:text-xl">
          {title}
        </h2>
        {subtitle && (
          <p className={`mt-1 text-sm leading-relaxed ${mutedTextClass}`}>{subtitle}</p>
        )}
      </div>

      <div
        role="progressbar"
        aria-valuenow={step}
        aria-valuemin={1}
        aria-valuemax={totalSteps}
        aria-label={`Step ${step} of ${totalSteps}`}
        className={`mt-4 h-1.5 w-full overflow-hidden rounded-full ${trackClass}`}
      >
        <div
          className={`h-full rounded-full transition-transform duration-200 ${barClass}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
