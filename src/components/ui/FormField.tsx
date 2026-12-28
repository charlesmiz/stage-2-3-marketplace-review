import type { InputHTMLAttributes, ReactNode } from 'react';

interface FormFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  id: string;
  helperText?: string;
  error?: string;
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
}

export function FormField({
  label,
  id,
  helperText,
  error,
  leftSlot,
  rightSlot,
  className = '',
  ...rest
}: FormFieldProps) {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-sm font-medium text-ink"
      >
        {label}
      </label>
      <div className="relative flex items-center">
        {leftSlot && (
          <div className="pointer-events-none absolute left-3.5 flex items-center text-ink-muted">
            {leftSlot}
          </div>
        )}
        <input
          id={id}
          aria-invalid={Boolean(error)}
          className={`min-h-[44px] w-full rounded-xl border bg-surface py-2.5 text-sm text-ink placeholder:text-ink-muted/70 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber disabled:cursor-not-allowed disabled:bg-canvas disabled:text-ink-muted ${
            leftSlot ? 'pl-10' : 'px-3.5'
          } ${rightSlot ? 'pr-11' : 'pr-3.5'} ${
            error ? 'border-status-danger' : 'border-hairline focus:border-brand-navy'
          } ${className}`}
          {...rest}
        />
        {rightSlot && (
          <div className="absolute right-1.5 flex items-center">
            {rightSlot}
          </div>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs font-medium text-status-danger">
          {error}
        </p>
      ) : helperText ? (
        <p className="text-xs text-ink-muted">{helperText}</p>
      ) : null}
    </div>
  );
}
