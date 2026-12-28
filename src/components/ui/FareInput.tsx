'use client';

interface FareInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  helperText?: string;
  error?: string;
  disabled?: boolean;
  guidanceLabel?: string;
}

/**
 * Prominent whole-Naira fare input with tabular numerals for Customer fare proposals (C05)
 * and Rider single counteroffers (R06).
 */
export function FareInput({
  id,
  label,
  value,
  onChange,
  placeholder = '0',
  helperText,
  error,
  disabled = false,
  guidanceLabel,
}: FareInputProps) {
  function handleRawChange(raw: string) {
    const digitsOnly = raw.replace(/[^0-9]/g, '');
    onChange(digitsOnly);
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
        {guidanceLabel && (
          <span className="text-xs font-medium text-ink-muted tabular-nums">
            {guidanceLabel}
          </span>
        )}
      </div>

      <div
        className={`flex min-h-[56px] items-center rounded-xl border bg-surface px-4 transition-colors focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-brand-amber ${
          error
            ? 'border-status-danger'
            : 'border-hairline focus-within:border-brand-navy'
        } ${disabled ? 'bg-canvas opacity-70' : ''}`}
      >
        <span
          aria-hidden="true"
          className="mr-2 text-xl font-bold text-brand-navy select-none"
        >
          ₦
        </span>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={value}
          onChange={(e) => handleRawChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          className="w-full min-w-0 bg-transparent py-3 text-2xl font-bold tracking-tight text-ink tabular-nums placeholder:text-ink-muted/40 focus:outline-none disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className="ml-2 text-xs font-semibold tracking-wider text-ink-muted uppercase select-none"
        >
          NGN
        </span>
      </div>

      {error ? (
        <p role="alert" className="text-xs font-medium text-status-danger">
          {error}
        </p>
      ) : helperText ? (
        <p className="text-xs leading-relaxed text-ink-muted">{helperText}</p>
      ) : null}
    </div>
  );
}
