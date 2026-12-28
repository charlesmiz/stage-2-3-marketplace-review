import type { ReactNode } from 'react';

interface BottomSheetProps {
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/**
 * Mobile-first bottom sheet surface (rounded-t-3xl with grab handle on 390px)
 * that adapts cleanly into a structured rounded-2xl panel on tablet/desktop.
 */
export function BottomSheet({ children, footer, className = '' }: BottomSheetProps) {
  return (
    <div
      className={`flex flex-col rounded-t-3xl border border-hairline bg-surface shadow-lg md:rounded-2xl md:shadow-none ${className}`}
    >
      <div className="flex justify-center pt-3 pb-1 md:hidden" aria-hidden="true">
        <span className="h-1.5 w-10 rounded-full bg-hairline" />
      </div>
      <div className="flex-1 p-4 sm:p-5">{children}</div>
      {footer && (
        <div className="border-t border-hairline bg-surface/95 p-4 sm:p-5 md:rounded-b-2xl">
          {footer}
        </div>
      )}
    </div>
  );
}
