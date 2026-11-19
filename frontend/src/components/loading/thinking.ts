/** Words the thinking status cycles through while AI work runs. */
export const THINKING_WORDS = [
  'Musing', 'Pondering', 'Mulling it over', 'Percolating', 'Cross-referencing', 'Distilling',
  'Ruminating', 'Deliberating', 'Synthesizing', 'Brewing', 'Collating', 'Contemplating',
  'Marinating', 'Noodling', 'Weighing the sources', 'Connecting the dots',
];

/** "Drafting chapters..." from the server becomes "Drafting chapters". */
export function cleanStep(step: string | null | undefined): string {
  return (step ?? '').trim().replace(/(\.{3}|…)$/, '').trim();
}

/** 9 → "9s", 252 → "4m 12s", 3720 → "1h 02m". */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
