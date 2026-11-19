import { routeDrafting, routeSupervision, tokensForWords } from '../ai/router.service.js';
import { childLogger } from '../../lib/logger.js';
import { createRedactor, PRIVACY_NOTE, redactionEnabled, type NamedDate, type Redactor } from '../care-study/redaction.js';
import { performResearch } from './research.service.js';
import { buildReferenceList, citedSources } from './references.service.js';
import { citationKey, type PaperSource } from './paper-source.js';
import {
  CARE_STUDY_STRUCTURE, buildCareStudyChapterPrompt, buildCareStudyFixPrompt, buildCaseRecord, buildCaseValuesPrompt,
  careStudySystemPrompt, checkAgainstRecord, formatCaseRecord, parseCaseValues,
  type CareStudyBrief, type CaseRecord,
} from './care-study.service.js';

const log = childLogger('care-study');

/**
 * Research for a care study: no web search and no embeddings, so nothing about
 * the case goes to an AI provider other than Anthropic (decision D1); no
 * Semantic Scholar (D8). Scholarly databases and repositories get the condition only.
 */
export const CARE_STUDY_RESEARCH = { webSearch: false, semanticScholar: false, keywordOnly: true } as const;

const MAX_FIX_ROUNDS = 2;

const reviewSystemPrompt = (labelledDates: boolean) => `${careStudySystemPrompt(labelledDates)}

You are now the reviewing tutor. Revise the chapter so that:
□ every fact matches the CASE RECORD exactly (names, dates, readings, results, times); remove anything not in it
□ the sections are present, numbered and in order, and the chapter starts with its heading
□ each Nursing Care Plan entry has all six labels and the diagnosis uses "related to … as evidenced by …"
□ interventions give a rationale and evaluations say whether the objective was met
□ medicines follow the MEDICINES rule exactly
□ citations come only from the SOURCES list, in exactly the form given
□ the writing is clear, third person, past tense, UK English, with no contractions
Return the complete revised chapter only.`;

/** The model calls and the search, injectable so a whole care study can be tested without them. */
export interface CareStudyDeps {
  draft(prompt: string, opts: { action: string; systemPrompt?: string; maxTokens: number }): Promise<string>;
  supervise(prompt: string, opts: { systemPrompt: string; maxTokens: number; meta: Record<string, unknown> }): Promise<{ text: string; truncated: boolean }>;
  research(query: string): Promise<Pick<Awaited<ReturnType<typeof performResearch>>, 'ghanaian' | 'citations'>>;
  /** The record's timeline is set from this day (tests fix it). */
  today?: Date;
}

const defaultDeps: CareStudyDeps = {
  draft: (prompt, opts) => routeDrafting(prompt, { action: opts.action }, { systemPrompt: opts.systemPrompt, maxTokens: opts.maxTokens }),
  supervise: (prompt, opts) => routeSupervision(prompt, opts),
  research: (query) => performResearch(query, CARE_STUDY_RESEARCH),
};

/**
 * Decision D5 for a generated care study: every date in the record reaches the
 * model as the event it marks ([Booking date], [LMP]), the order form's
 * facility as [Facility]. Gestational ages stay in the record as written. The
 * client and partner are fictional, so their names stay.
 */
export function recordRedactor(r: CaseRecord): Redactor {
  const sixWeeks = r.postnatalVisits.length - 1;
  const namedDates: NamedDate[] = [
    { date: r.lmp, label: 'LMP' },
    { date: r.edd, label: 'EDD' },
    { date: r.firstContact, label: 'Booking date' },
    { date: r.homeVisit, label: 'First home visit date' },
    ...r.visits.map((v, i) => ({ date: v.date, label: `Antenatal visit ${i + 1} date` })),
    { date: r.admission, label: 'Admission date' },
    { date: r.delivery, label: 'Delivery date' },
    ...r.postnatalDays.map((p) => ({ date: p.date, label: `Postnatal day ${p.day} date` })),
    { date: r.discharge, label: 'Discharge date' },
    ...r.postnatalVisits.map((p, i) => ({ date: p.date, label: i === sixWeeks ? 'Six-week postnatal visit date' : 'Postnatal home visit date' })),
  ];
  return createRedactor({
    namedDates,
    facilities: r.brief.facility ? [r.brief.facility] : [],
    keepNames: [r.values.client.name, r.values.partner.name],
    corpus: [r.brief.caseFocus],
  });
}

/** The same calls, sending only labels and putting the real values back in each reply. */
function privately(deps: CareStudyDeps, redactor: Redactor | null): CareStudyDeps {
  if (!redactor) return deps;
  const send = (prompt: string) => {
    const safe = redactor.redact(prompt);
    return safe === prompt ? prompt : `${PRIVACY_NOTE}\n\n${safe}`;
  };
  return {
    ...deps,
    draft: async (prompt, opts) => redactor.restore(await deps.draft(send(prompt), opts)),
    supervise: async (prompt, opts) => {
      const reply = await deps.supervise(send(prompt), opts);
      return { ...reply, text: redactor.restore(reply.text) };
    },
  };
}

/** The case focus as a database search: without the facility or any date. */
function searchQuery(brief: CareStudyBrief, redact: boolean): string {
  if (!redact) return brief.caseFocus;
  const safe = createRedactor({ facilities: brief.facility ? [brief.facility] : [] }).redact(brief.caseFocus);
  return safe.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function uniqueSources(list: PaperSource[]): PaperSource[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    const key = (s.doi || s.title.toLowerCase()).slice(0, 120);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function createRecord(brief: CareStudyBrief, deps: CareStudyDeps): Promise<CaseRecord> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const raw = await deps.draft(buildCaseValuesPrompt(brief), { action: 'care-study-case', maxTokens: 2500 });
    const values = parseCaseValues(raw, brief);
    if (values) return buildCaseRecord(brief, values, deps.today);
    log.warn({ attempt }, 'Case values were not usable; asking again');
  }
  throw new Error('Could not create a consistent case record');
}

/** Write, review, then check one chapter against the record and fix what disagrees. */
async function writeChapter(
  chapter: (typeof CARE_STUDY_STRUCTURE)[number],
  record: CaseRecord,
  ctx: { recordText: string; sourceLines: string[]; previous: string; institution?: string; deps: CareStudyDeps; labelledDates: boolean },
): Promise<string> {
  const { deps } = ctx;
  const systemPrompt = careStudySystemPrompt(ctx.labelledDates);
  const maxTokens = tokensForWords(Math.ceil(chapter.wordTarget * 1.25));
  const prompt = buildCareStudyChapterPrompt({ chapter, record: ctx.recordText, sources: ctx.sourceLines, previous: ctx.previous, institution: ctx.institution });
  let text = await deps.draft(prompt, { action: 'care-study-chapter', systemPrompt, maxTokens });

  try {
    const reviewed = await deps.supervise(
      `${prompt}\n\nCHAPTER TO REVISE:\n${text}`,
      { systemPrompt: reviewSystemPrompt(ctx.labelledDates), maxTokens, meta: { action: 'care-study-review', chapter: chapter.num } },
    );
    if (!reviewed.truncated && reviewed.text.trim()) text = reviewed.text.trim();
  } catch (err) {
    log.warn({ chapter: chapter.num, err: (err as Error).message }, 'Care study review failed; keeping the draft');
  }

  let issues = checkAgainstRecord(text, record);
  for (let round = 1; round <= MAX_FIX_ROUNDS && issues.length; round++) {
    log.info({ chapter: chapter.num, round, issues: issues.length }, 'Fixing facts that disagree with the case record');
    const fixed = await deps.draft(buildCareStudyFixPrompt(text, issues, ctx.recordText), { action: 'care-study-fix', systemPrompt, maxTokens });
    const fixedIssues = checkAgainstRecord(fixed, record);
    if (fixed.trim() && fixedIssues.length < issues.length) {
      text = fixed.trim();
      issues = fixedIssues;
    } else {
      break;
    }
  }
  // A count only: the issues quote the chapter's dates and readings.
  if (issues.length) log.warn({ chapter: chapter.num, issues: issues.length }, 'Care study chapter still disagrees with the case record');
  return text;
}

export interface CareStudyResult {
  title: string;
  content: string;
  sources: PaperSource[];
  record: CaseRecord;
}

export async function writeCareStudy(
  brief: CareStudyBrief,
  opts: { institution?: string; onProgress: (step: string, percent: number) => Promise<void>; deps?: Partial<CareStudyDeps> },
): Promise<CareStudyResult> {
  const base: CareStudyDeps = { ...defaultDeps, ...opts.deps };
  const redact = redactionEnabled();
  const facilities = brief.facility ? [brief.facility] : [];

  await opts.onProgress('Creating the case record...', 5);
  // Before the record exists, only the order form can carry anything identifying.
  const record = await createRecord(brief, privately(base, redact ? createRedactor({ facilities, corpus: [brief.caseFocus] }) : null));
  const deps = privately(base, redact ? recordRedactor(record) : null);
  const recordText = formatCaseRecord(record);

  await opts.onProgress('Finding sources on the condition...', 12);
  const research = await deps.research(`${searchQuery(brief, redact)} midwifery care`);
  const sources = uniqueSources([...research.ghanaian.map((g) => g.source), ...research.citations]).slice(0, 25);
  const sourceLines = sources.map((s) => `${citationKey(s)} — ${s.title}`);

  const chapters: string[] = [];
  for (const [i, chapter] of CARE_STUDY_STRUCTURE.entries()) {
    await opts.onProgress(`Writing and checking Chapter ${chapter.num}...`, 20 + i * 18);
    chapters.push(await writeChapter(chapter, record, {
      recordText, sourceLines, previous: chapters.join('\n\n'), institution: opts.institution, deps, labelledDates: redact,
    }));
  }

  await opts.onProgress('Assembling...', 90);
  const body = chapters.join('\n\n');
  const cited = citedSources(body, sources);
  const references = cited.length ? `\n\n${buildReferenceList(cited)}` : '';
  return {
    title: `A Client/Family Centred Maternity Care Study on Madam ${record.values.client.name}`,
    content: `${body}${references}`,
    sources,
    record,
  };
}
