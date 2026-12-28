import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant =
  | 'primary'
  | 'accent'
  | 'secondary'
  | 'danger'
  | 'outline-danger'
  | 'success'
  | 'ghost';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-brand-navy text-white hover:bg-brand-navy-hover active:scale-[0.99] border border-transparent',
  accent:
    'bg-brand-amber text-brand-navy hover:bg-brand-amber-hover active:scale-[0.99] border border-transparent font-semibold',
  secondary:
    'bg-surface text-brand-navy border border-hairline hover:bg-canvas active:scale-[0.99]',
  danger:
    'bg-status-danger text-white hover:opacity-95 active:scale-[0.99] border border-transparent',
  'outline-danger':
    'bg-surface text-status-danger border border-status-danger-border hover:bg-status-danger-soft active:scale-[0.99]',
  success:
    'bg-status-success text-white hover:opacity-95 active:scale-[0.99] border border-transparent',
  ghost:
    'bg-transparent text-brand-navy hover:bg-brand-navy/5 border border-transparent',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-xs',
  md: 'min-h-[44px] px-4 py-2 text-sm',
  lg: 'min-h-[48px] px-6 py-3 text-sm',
};

export function Button({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  className = '',
  disabled,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap shrink-0 transition-[background-color,transform,opacity] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber disabled:cursor-not-allowed disabled:opacity-50 ${
        VARIANT_CLASSES[variant]
      } ${SIZE_CLASSES[size]} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
