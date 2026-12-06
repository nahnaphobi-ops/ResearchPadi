import type { ReactNode } from 'react';

/**
 * Skeleton loaders: grey blocks in the shape of the content that is loading,
 * used instead of spinners. The sweep stops when the device asks for reduced
 * motion (index.css).
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden className={`rp-skeleton rounded-md ${className}`} />;
}

/** Lines of text; the last one is shorter, like the end of a paragraph. */
export function SkeletonText({ lines = 3, className = '', lineClassName = 'h-3' }: { lines?: number; className?: string; lineClassName?: string }) {
  const widths = ['w-full', 'w-11/12', 'w-10/12', 'w-full', 'w-9/12'];
  return (
    <div aria-hidden className={`space-y-2 ${className}`}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={`${lineClassName} ${i === lines - 1 && lines > 1 ? 'w-7/12' : widths[i % widths.length]}`} />
      ))}
    </div>
  );
}

/**
 * Wraps a skeleton so screen readers hear what is loading ("Loading your papers"),
 * not a series of empty blocks.
 */
export function LoadingRegion({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}
