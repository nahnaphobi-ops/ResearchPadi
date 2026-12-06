import { findIdentifiers } from './privacy.js';
import { hasPrivacyLabels, PRIVACY_NOTE } from './redaction.js';

/**
 * Checks for a live care study run (scripts/care-study-privacy-check.ts): what each
 * model call was sent, and how its reply treated the privacy labels. Pure, so the
 * checks themselves are tested without a model.
 */

export interface ModelCall {
  kind: 'draft' | 'supervise';
  /** Exactly as the model received it (after redaction), system prompt first. */
  prompt: string;
  /** Exactly as the model replied (before the labels were swapped back). */
  reply: string;
}

export interface Leak {
  call: number;
  kind: 'date' | 'facility' | 'ward_bed';
  /** The text that should not have reached the model. */
  text: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Dates, the given facilities and ward or bed numbers that reached the model in a prompt. */
export function promptLeaks(calls: ModelCall[], facilities: string[]): Leak[] {
  const leaks: Leak[] = [];
  const facilityRes = facilities.filter((f) => f.trim().length >= 3).map((f) => new RegExp(escape(f.trim()).replace(/ /g, '\\s+'), 'gi'));
  calls.forEach((c, call) => {
    for (const s of findIdentifiers(c.prompt)) {
      if (s.kind === 'date' || s.kind === 'ward_bed' || s.kind === 'facility') leaks.push({ call, kind: s.kind, text: c.prompt.slice(s.start, s.end) });
    }
    for (const re of facilityRes) for (const m of c.prompt.matchAll(re)) leaks.push({ call, kind: 'facility', text: m[0] });
  });
  return leaks;
}

/** Bracketed labels in a text, for which `isLabel` says yes. */
export function labelsIn(text: string, isLabel: (inner: string) => boolean): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\[([^[\]\n]{1,60})\]/g)) if (isLabel(m[1])) found.add(m[1]);
  return [...found];
}

export interface LabelUse {
  label: string;
  /** Times the reply copied the label exactly, brackets included. */
  kept: number;
  /** Times the label's words appear without brackets: possibly rewritten, so never restored. */
  unbracketed: number;
  /** Up to three short pieces of the reply around an unbracketed use. */
  examples: string[];
}

/** How each label sent in a call came back in its reply. */
export function labelUse(call: ModelCall, isLabel: (inner: string) => boolean): LabelUse[] {
  // The standard note's examples ([Day 3], [LMP], [Facility]) are not labels this call set.
  return labelsIn(call.prompt.replace(PRIVACY_NOTE, ''), isLabel).map((label) => {
    const kept = [...call.reply.matchAll(new RegExp(`\\[${escape(label)}\\]`, 'gi'))].length;
    const bare = [...call.reply.matchAll(new RegExp(`(?<!\\[)\\b${escape(label)}\\b(?!\\])`, 'gi'))];
    const examples = bare.slice(0, 3).map((m) => call.reply.slice(Math.max(0, m.index! - 40), m.index! + m[0].length + 40).replace(/\s+/g, ' '));
    return { label, kept, unbracketed: bare.length, examples };
  });
}

export interface FinalTextCheck {
  /** "[Student to supply: …]": a label the model used that this study never set. */
  studentToSupply: number;
  /** Labels left in the delivered text that were never swapped back. */
  leftoverLabels: string[];
}

export function finalTextCheck(content: string): FinalTextCheck {
  const studentToSupply = [...content.matchAll(/\[Student to supply:[^\]]*\]/g)].length;
  const leftoverLabels = labelsIn(content, (inner) => hasPrivacyLabels(`[${inner}]`));
  return { studentToSupply, leftoverLabels };
}
