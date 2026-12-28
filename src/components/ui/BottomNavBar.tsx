'use client';

import type { ComponentType } from 'react';

export interface BottomNavItem<T extends string> {
  id: T;
  label: string;
  Icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  badge?: string;
}

interface BottomNavBarProps<T extends string> {
  items: BottomNavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  ariaLabel: string;
}

/**
 * Mobile fixed bottom tab bar (60px height + safe-area inset; strictly <= 15% mobile viewport cap).
 * Every item guarantees >= 44x44px touch target and single-line labels.
 */
export function BottomNavBar<T extends string>({
  items,
  activeId,
  onSelect,
  ariaLabel,
}: BottomNavBarProps<T>) {
  const gridColsClass =
    items.length === 3 ? 'grid-cols-3' : items.length === 5 ? 'grid-cols-5' : 'grid-cols-4';

  return (
    <nav
      aria-label={ariaLabel}
      className="fixed right-0 bottom-0 left-0 z-40 border-t border-hairline bg-surface/95 backdrop-blur-md pb-safe md:hidden"
    >
      <div className={`grid h-[60px] items-center ${gridColsClass}`}>
        {items.map(({ id, label, Icon }) => {
          const active = activeId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber ${
                active ? 'text-brand-navy font-semibold' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 h-0.5 w-8 -translate-x-1/2 rounded-full bg-brand-amber"
                />
              )}
              <Icon className="h-5 w-5 shrink-0" aria-hidden={true} />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
