import { Check, Clock, AlertCircle } from 'lucide-react';

export type StepState = 'complete' | 'current' | 'upcoming' | 'blocked';

export interface TimelineStepItem {
  id: string;
  label: string;
  description?: string;
  timestamp?: string;
  state: StepState;
}

interface TimelineStepperProps {
  steps: TimelineStepItem[];
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

export function TimelineStepper({
  steps,
  orientation = 'vertical',
  className = '',
}: TimelineStepperProps) {
  if (orientation === 'horizontal') {
    return (
      <ol
        className={`grid gap-2 ${
          steps.length === 4 ? 'grid-cols-4' : steps.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
        } ${className}`}
      >
        {steps.map((step, index) => {
          const circleClass =
            step.state === 'complete'
              ? 'bg-status-success text-white border-status-success'
              : step.state === 'current'
                ? 'bg-brand-navy text-white border-brand-navy ring-4 ring-brand-navy/10'
                : step.state === 'blocked'
                  ? 'bg-status-danger-soft text-status-danger border-status-danger-border'
                  : 'bg-canvas text-ink-muted border-hairline';

          return (
            <li key={step.id} className="flex flex-col items-center text-center">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${circleClass}`}
              >
                {step.state === 'complete' ? (
                  <Check className="h-4 w-4" aria-hidden="true" />
                ) : step.state === 'blocked' ? (
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </div>
              <span
                className={`mt-1.5 text-[11px] font-semibold leading-tight ${
                  step.state === 'upcoming' ? 'text-ink-muted' : 'text-ink'
                }`}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <ol className={`space-y-4 ${className}`}>
      {steps.map((step, index) => {
        const isLast = index === steps.length - 1;
        const circleClass =
          step.state === 'complete'
            ? 'bg-status-success text-white border-status-success'
            : step.state === 'current'
              ? 'bg-brand-amber text-brand-navy border-brand-amber'
              : step.state === 'blocked'
                ? 'bg-status-danger-soft text-status-danger border-status-danger-border'
                : 'bg-canvas text-ink-muted border-hairline';

        return (
          <li key={step.id} className="relative flex items-start gap-3">
            {!isLast && (
              <span
                aria-hidden="true"
                className="absolute top-8 bottom-[-16px] left-[13px] w-px bg-hairline"
              />
            )}
            <div
              className={`relative z-10 mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${circleClass}`}
            >
              {step.state === 'complete' ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : step.state === 'current' ? (
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              ) : step.state === 'blocked' ? (
                <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                index + 1
              )}
            </div>
            <div className="min-w-0 flex-1 pb-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p
                  className={`text-sm font-semibold ${
                    step.state === 'upcoming' ? 'text-ink-muted' : 'text-ink'
                  }`}
                >
                  {step.label}
                </p>
                {step.timestamp && (
                  <span className="text-xs text-ink-muted tabular-nums">
                    {step.timestamp}
                  </span>
                )}
              </div>
              {step.description && (
                <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                  {step.description}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
