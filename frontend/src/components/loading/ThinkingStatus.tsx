import { useEffect, useState } from 'react';
import ShimmerText, { type ShimmerTone } from './ShimmerText';
import { cleanStep, formatElapsed, THINKING_WORDS } from './thinking';

/**
 * The "Musing…" status line, in the style of Claude's loader: a shimmering word
 * that changes every few seconds, how long the work has run, and under it the
 * real step from the server ("Drafting Chapter 3"). The playful word sets the
 * mood; the step line is the honest progress, and the only part screen
 * readers announce.
 */
const ROTATE_MS = 2800;

function useRotatingWord(words: string[]): string {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * words.length));
  useEffect(() => {
    const timer = setInterval(() => setIndex((i) => (i + 1) % words.length), ROTATE_MS);
    return () => clearInterval(timer);
  }, [words.length]);
  return words[index % words.length];
}

function useElapsed(since: string | number | Date | undefined): number | null {
  const start = since === undefined ? null : new Date(since).getTime();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (start === null || Number.isNaN(start)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start]);
  if (start === null || Number.isNaN(start)) return null;
  return (now - start) / 1000;
}

function PulseDot({ small }: { small?: boolean }) {
  const size = small ? 'h-2 w-2' : 'h-2.5 w-2.5';
  return (
    <span aria-hidden className={`relative inline-flex shrink-0 ${size}`}>
      <span className="absolute inline-flex h-full w-full rounded-full bg-brand opacity-50 animate-ping [animation-duration:1.8s]" />
      <span className={`relative inline-flex rounded-full bg-brand ${size}`} />
    </span>
  );
}

export default function ThinkingStatus({ step, since, size = 'md', tone = 'brand', words = THINKING_WORDS, className = '' }: {
  /** The real step, e.g. papers.progress_step. */
  step?: string | null;
  /** When the work started; shows the running time. */
  since?: string | number | Date;
  size?: 'md' | 'sm';
  tone?: ShimmerTone;
  words?: string[];
  className?: string;
}) {
  const word = useRotatingWord(words);
  const elapsed = useElapsed(since);
  const realStep = cleanStep(step);

  if (size === 'sm') {
    return (
      <p role="status" className={`flex items-center gap-1.5 text-[12px] ${className}`}>
        <PulseDot small />
        <ShimmerText tone={tone} className="font-medium">
          <span aria-hidden>{word}…</span>
        </ShimmerText>
        {realStep
          ? <span className="text-muted truncate"><span aria-hidden>· </span>{realStep}</span>
          : <span className="sr-only">Working</span>}
      </p>
    );
  }

  return (
    <div className={className}>
      <div className="flex items-center gap-2.5" aria-hidden>
        <PulseDot />
        <ShimmerText tone={tone} className="font-semibold text-[15px]">{word}…</ShimmerText>
        {elapsed !== null && <span className="text-muted text-sm tabular-nums">· {formatElapsed(elapsed)}</span>}
      </div>
      <p role="status" aria-live="polite" className="mt-1 pl-5 text-sm text-muted">
        {realStep || <span className="sr-only">Working on it</span>}
      </p>
    </div>
  );
}
