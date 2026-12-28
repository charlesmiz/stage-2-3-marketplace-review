import type { ReactNode } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  render: (row: T) => ReactNode;
  mobileHide?: boolean;
}

interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  emptyTitle: string;
  emptyDescription: string;
  emptyAction?: ReactNode;
  loading?: boolean;
  caption?: string;
}

/**
 * Responsive data grid: high-density table on desktop (lg+) and stacked accessible
 * summary cards on mobile/tablet (< 1024px) to eliminate cramped horizontal scrolling.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  emptyTitle,
  emptyDescription,
  emptyAction,
  loading = false,
  caption,
}: DataTableProps<T>) {
  if (loading) {
    return (
      <div className="space-y-2.5 p-4" aria-busy="true" aria-label="Loading records">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-12 w-full animate-pulse rounded-xl bg-canvas"
          />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="p-4 sm:p-6">
        <EmptyState
          title={emptyTitle}
          description={emptyDescription}
          action={emptyAction}
        />
      </div>
    );
  }

  return (
    <div>
      {/* Desktop Table View (lg+) */}
      <div className="hidden overflow-x-auto lg:block">
        <table className="w-full border-collapse text-left text-sm">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead>
            <tr className="border-b border-hairline bg-canvas/60 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={`px-4 py-3 whitespace-nowrap ${
                    col.align === 'right' ? 'text-right' : 'text-left'
                  }`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {rows.map((row) => {
              const interactive = Boolean(onRowClick);
              return (
                <tr
                  key={rowKey(row)}
                  onClick={interactive ? () => onRowClick?.(row) : undefined}
                  className={`transition-colors ${
                    interactive
                      ? 'cursor-pointer hover:bg-canvas/70'
                      : 'hover:bg-canvas/40'
                  }`}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-4 py-3.5 align-middle ${
                        col.align === 'right' ? 'text-right tabular-nums' : 'text-left'
                      }`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile & Tablet Stacked Card View (< lg) */}
      <div className="divide-y divide-hairline lg:hidden">
        {rows.map((row) => {
          const visibleCols = columns.filter((col) => !col.mobileHide);
          const interactive = Boolean(onRowClick);
          return (
            <div
              key={rowKey(row)}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              onClick={interactive ? () => onRowClick?.(row) : undefined}
              onKeyDown={
                interactive
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowClick?.(row);
                      }
                    }
                  : undefined
              }
              className={`space-y-2.5 p-4 ${
                interactive
                  ? 'cursor-pointer transition-colors hover:bg-canvas/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber'
                  : ''
              }`}
            >
              {visibleCols.map((col) => (
                <div
                  key={col.key}
                  className="flex items-start justify-between gap-4 text-sm"
                >
                  <span className="text-xs font-medium text-ink-muted">
                    {col.header}
                  </span>
                  <div className="text-right">{col.render(row)}</div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
