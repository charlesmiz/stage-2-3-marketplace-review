'use client';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
}

interface SegmentedToggleProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  activeTone?: 'navy' | 'success';
  className?: string;
}

export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  activeTone = 'navy',
  className = '',
}: SegmentedToggleProps<T>) {
  const activeClass =
    activeTone === 'success'
      ? 'bg-status-success text-white shadow-xs'
      : 'bg-brand-navy text-white shadow-xs';

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-hairline bg-canvas p-1 ${
        fullWidth ? 'w-full' : ''
      } ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber disabled:cursor-not-allowed disabled:opacity-50 ${
              fullWidth ? 'flex-1' : 'shrink-0'
            } ${
              size === 'sm'
                ? 'min-h-[40px] px-3 text-xs'
                : 'min-h-[44px] px-4 text-sm'
            } ${
              active
                ? activeClass
                : 'text-ink-muted hover:bg-surface/70 hover:text-ink'
            }`}
          >
            <span>{opt.label}</span>
            {typeof opt.count === 'number' && (
              <span
                className={`text-xs tabular-nums ${
                  active ? 'text-white/85' : 'text-ink-muted'
                }`}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
