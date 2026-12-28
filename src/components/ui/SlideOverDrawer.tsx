'use client';

import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface SlideOverDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  side?: 'right' | 'left';
  widthClass?: string;
}

/**
 * Accessible slide-over drawer: full width on 390px mobile, max-w-md on tablet,
 * and max-w-[480px] on desktop. Closes on Escape or backdrop click.
 */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  side = 'right',
  widthClass = 'w-full sm:max-w-md lg:max-w-[480px]',
}: SlideOverDrawerProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-brand-navy/45 backdrop-blur-[2px] transition-opacity"
      />
      <div
        className={`relative z-10 flex h-full flex-col bg-surface shadow-xl ${widthClass} ${
          side === 'right' ? 'ml-auto border-l border-hairline' : 'mr-auto border-r border-hairline'
        }`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight text-ink sm:text-lg">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-hairline text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>

        {footer && (
          <div className="border-t border-hairline bg-canvas/50 px-5 py-4 pb-safe">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
