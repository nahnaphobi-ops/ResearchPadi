import { aiCall } from '../ai/gateway.service.js';
import { buildChapterPrompt } from '../ai/prompts.js';
import { tokensForWords } from '../ai/router.service.js';
import type { ClaimOutcome } from '../citations/agent/agent.js';
import type { LibraryItem } from '../citations/agent/library.js';
import { checkCitations, stripUnknownCitations } from './keys.js';

/**
 * v2 drafting: Sonnet writes each chapter in Markdown and cites only by
 * library key. After each chapter the keys are checked; a chapter with a key
 * outside the library (or an author-year citation) is written again, up to
 * the retry limit. What is still wrong after that is taken out and reported,
 * and the paper is held for the supervisor.
 */

export interface ChapterSpec {
  num: number;
  title: string;
  sections: string[];
  wordTarget: number;
}

export interface PaperInfo {
  paperId: string;
  topic: string;
  course: string;
  institution_name: string;
  institution_type: string;
  programme: string;
}

export interface WriteCall {
  system: string;
  user: string;
  maxTokens: number;
  /** For the usage log: ids, stage and counters only, never paper text. */
  meta: Record<string, unknown>;
}

export type Writer = (call: WriteCall) => Promise<{ text: string; truncated: boolean }>;

export interface KeyedChapter {
  text: string;
  attempts: number;
  /** Keys still outside the library after the last attempt (now taken out of the text). */
  unknownKeys: string[];
  /** Author-year citations still in the text after the last attempt. */
  authorYear: number;
  /** The last attempt stopped at the token limit. */
  truncated: boolean;
}

function names(item: LibraryItem): string {
  const fam = item.record.authors.map((a) => a.family).filter(Boolean);
  if (!fam.length) return item.record.publisher || 'Unknown';
  if (fam.length === 1) return fam[0];
  if (fam.length === 2) return `${fam[0]} & ${fam[1]}`;
  return `${fam[0]} et al.`;
}

/** One line per library work: key, short author-date, title and where it appeared. */
export function librarySourceLines(lib: LibraryItem[], supportByKey: ReadonlyMap<string, string[]>): string {
  return lib
    .map((item) => {
      const r = item.record;
      const where = r.containerTitle || r.publisher;
      const methods = (supportByKey.get(item.key) ?? []).length === 0 ? ' (methods text)' : '';
      return `@${item.key} — ${names(item)} (${r.year ?? 'n.d.'}). ${r.title.replace(/\s+/g, ' ').trim()}.${where ? ` ${where}.` : ''}${methods}`;
    })
    .join('\n');
}

/** Stable for every chapter of the paper, so it is sent as the cached system prompt. */
export function keyedDraftSystem(planText: string, lib: LibraryItem[], supportByKey: ReadonlyMap<string, string[]>): string {
  return `You write one chapter at a time of a research paper for a Ghanaian student. The paper plan, the sources and the format below hold for every chapter.

PAPER PLAN (follow it exactly: objectives, research questions, themes, study area, sample size; the claim list says how to treat each claim):
${planText}

SOURCES (the only works you may cite, each by its key; each one has been checked against real scholarly databases):
${librarySourceLines(lib, supportByKey) || '(none)'}

CITING:
- Cite only by key, in Pandoc form: [@key] after the statement it supports; several sources: [@key1; @key2]; with a page: [@key, p. 12]; naming the author in the sentence: @key found that...
- Never write an author and year yourself, such as (Mensah, 2021). Where the chapter instructions show an author-year citation, for example (Creswell & Creswell, 2018) or (Author, Year), write that work's key if it is in SOURCES, and leave the citation out if it is not.
- A key that is not in SOURCES fails the automatic check and the chapter is written again.
- Never invent a source, author, statistic or quotation. If no source supports a statement, write it without a citation only when it is common knowledge; otherwise leave it out.

FORMAT (Markdown):
- First line: # CHAPTER <number>. Second line: # <CHAPTER TITLE IN CAPITALS>.
- Section headings: ## 2.1 Section Title. Subsections: ### 2.1.1 Title. End every chapter with a Chapter Summary section.
- Bold with **text** only where it helps. No HTML.
- Tables: Markdown pipe tables, with a caption line above, such as: Table 4.1: Demographic Characteristics of Respondents
- Equations: LaTeX maths only, inside $...$ within a sentence or $$...$$ on its own line. No other LaTeX: no documents, sections, packages or commands outside maths.
- Figures and diagrams: never draw them. Put a placeholder where the figure belongs:
::: {#fig:short-name .placeholder}
Caption: Conceptual Framework of the Study
Description: what the figure shows, its parts and how they connect
:::`;
}

/** Per claim: the keys to cite, the keys to soften with, or leave the claim out. */
export function keyedEvidenceBrief(claims: ClaimOutcome[], claimText: ReadonlyMap<string, string>): string {
  const cite = (keys: string[]) => `[${keys.map((k) => `@${k}`).join('; ')}]`;
  const lines = claims.map((c) => {
    const text = claimText.get(c.id) ?? '';
    const head = `- ${c.id} (${c.section})`;
    if (c.action === 'cite' && c.keys.length) return `${head} CITE ${cite(c.keys)}: ${text}`;
    if (c.action === 'soften' && c.keys.length) {
      return `${head} SOFTEN: the sources only partly support this; state only what ${cite(c.keys)} supports, in careful wording: ${text}`;
    }
    return `${head} LEAVE OUT: no source supports this; do not state it as fact: ${text}`;
  });
  return ['CLAIMS CHECKED AGAINST REAL SOURCES (follow the instruction for each claim):', ...lines].join('\n');
}

function feedback(unknown: string[], authorYear: number): string {
  const parts: string[] = [];
  if (unknown.length) parts.push(`it cited keys that are not in SOURCES: ${unknown.join(', ')}`);
  if (authorYear) parts.push(`it wrote ${authorYear} author-year citation${authorYear === 1 ? '' : 's'} instead of keys`);
  return `\n\nYOUR PREVIOUS VERSION OF THIS CHAPTER FAILED THE CITATION CHECK: ${parts.join('; and ')}. Write the chapter again, citing only keys listed in SOURCES, in the [@key] form.`;
}

export async function draftKeyedChapter(args: {
  chapter: ChapterSpec;
  paper: PaperInfo;
  system: string;
  library: LibraryItem[];
  /** Earlier chapters, for continuity. */
  previous: string;
  /** Rewrites after the first attempt. */
  retries: number;
  write: Writer;
}): Promise<KeyedChapter> {
  const { chapter: ch, paper: p } = args;
  const allowed = new Set(args.library.map((i) => i.key));
  const base = buildChapterPrompt(
    ch.num, ch.title, ch.sections, ch.wordTarget, p.topic, p.course, p.institution_name, p.programme, p.institution_type,
    '', args.previous, [], undefined, undefined, true,
  );

  let note = '';
  let last = { text: '', truncated: false };
  let check = checkCitations('', allowed);
  let attempts = 0;
  for (let attempt = 1; attempt <= args.retries + 1; attempt++) {
    attempts = attempt;
    last = await args.write({
      system: args.system,
      user: base + note,
      maxTokens: tokensForWords(ch.wordTarget),
      meta: { paperId: p.paperId, stage: 'draft', chapter: ch.num, attempt },
    });
    check = checkCitations(last.text, allowed);
    if (check.ok) break;
    note = feedback(check.unknown, check.authorYear);
  }

  return {
    text: check.unknown.length ? stripUnknownCitations(last.text, allowed) : last.text,
    attempts,
    unknownKeys: check.unknown,
    authorYear: check.authorYear,
    truncated: last.truncated,
  };
}

/** The writer the pipeline uses: one gateway call, the system prompt cached so each chapter reuses it. */
export function liveWriter(model: string): Writer {
  return async ({ system, user, maxTokens, meta }) => {
    const res = await aiCall({
      prompt: user,
      systemPrompt: system || undefined,
      cachePrompt: Boolean(system),
      tier: 'drafting',
      preferredModel: model,
      maxTokens,
      background: true,
      meta,
    });
    return { text: res.text, truncated: res.truncated };
  };
}
