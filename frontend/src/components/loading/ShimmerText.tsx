import type { ReactNode } from 'react';

export type ShimmerTone = 'muted' | 'brand' | 'ink' | 'office' | 'light';

const TONE: Record<ShimmerTone, string> = {
  muted: '',
  brand: 'rp-shimmer-brand',
  ink: 'rp-shimmer-ink',
  office: 'rp-shimmer-office',
  light: 'rp-shimmer-light',
};

/**
 * Text with a light band sweeping across it: the busy state of a button label
 * ("Searching…") or a status line, in place of a spinner.
 */
export default function ShimmerText({ children, tone = 'muted', active = true, className = '' }: {
  children: ReactNode;
  tone?: ShimmerTone;
  /** When false the text is shown plainly, so a label can switch without moving. */
  active?: boolean;
  className?: string;
}) {
  if (!active) return <span className={className}>{children}</span>;
  return <span className={`rp-shimmer ${TONE[tone]} ${className}`}>{children}</span>;
}
