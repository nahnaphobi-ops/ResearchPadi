import type { Paper } from '../types';

/**
 * Written and waiting for our team: the v2 final check, or a care study held
 * by the privacy check. Students see both as "In final check".
 */
export const isHeld = (status: Paper['status']) => status === 'in_final_check' || status === 'held_for_privacy';

/**
 * Still being written: show progress and keep polling. A held paper is
 * written and waiting for our team to release it, so polling stops; the
 * student sees it when they next open the page.
 */
export const isGenerating = (status: Paper['status']) =>
  status !== 'completed' && status !== 'failed' && !isHeld(status);
