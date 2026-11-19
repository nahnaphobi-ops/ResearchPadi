import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminLayout from '../../components/admin/AdminLayout';
import { PanelSkeleton, RowListSkeleton } from '../../components/loading/PageSkeletons';
import { adminService } from '../../services/adminService';
import { apiErrorMessage } from '../../utils/apiError';
import type {
  FinalCheckDetail, FinalCheckPaper, FinalCheckSuggestion, HoldCode, PrivacyFlagCategory, PrivacyFlagRow, VersionStage,
} from '../../types/admin';

/**
 * The supervisor's final check: every v2 paper, and every generated care
 * study the privacy check flagged, waits here until an admin releases it.
 * Nothing reaches the student before Release.
 */

const REASON_LABEL: Record<HoldCode, string> = {
  pipeline_failed: 'Generation failed after drafting began: retry or refund',
  citation_keys: 'Citation keys outside the library were taken out',
  author_year: 'Author-year citations left in the text',
  chapter_cut_off: 'A chapter stopped at the length limit',
  citation_needed: 'Places marked [citation needed]',
  review_open_issues: 'High-severity review issues still open',
  review_failed: 'The review stopped early (model error)',
  review_timeout: 'The review hit its time limit',
  library_stopped: 'The source search stopped at its budget or time limit',
  claims_left_out: 'Claims no source supported (left out of the paper)',
  privacy_flags: 'Privacy flags to clear or fix',
};

const CATEGORY_LABEL: Record<PrivacyFlagCategory, string> = {
  date: 'Exact date',
  facility: 'Named health facility',
  ward_bed: 'Ward, bed or room number',
  contact: 'Phone number or email',
  id_number: 'ID or folder number',
  address: 'Address',
  full_name: 'Full name',
  other: 'Could identify someone',
  check_failed: 'The AI privacy check failed: read the whole paper',
};

const STAGE_LABEL: Record<VersionStage, string> = {
  draft: 'Draft',
  'review-r1': 'After review round 1',
  'review-r2': 'After review round 2',
  final: 'Final (with abstract and references)',
  'supervisor-edit': 'Your edit',
};

const FIX_LABEL: Record<FinalCheckSuggestion['fix'], string> = {
  applied: 'Applied',
  stale: 'Not applied: passage changed',
  ambiguous: 'Not applied: passage appears more than once',
  rejected_keys: 'Not applied: fix broke a citation',
  declined: 'Editor declined',
  no_fix: 'Editor returned nothing',
  not_applied: 'Left for you',
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

function ReasonChips({ reasons }: { reasons: FinalCheckPaper['final_check_reasons'] }) {
  if (!reasons.length) return <span className="text-xs text-green-700 font-semibold">No problems found</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {reasons.map((r) => (
        <span
          key={r.code}
          className={`px-2 py-1 rounded text-xs font-semibold ${r.code === 'pipeline_failed' || r.code === 'privacy_flags' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}
        >
          {REASON_LABEL[r.code] ?? r.code}{r.count > 1 ? ` (${r.count})` : ''}
        </span>
      ))}
    </div>
  );
}

/** Paragraph spans, split the way the backend numbers them (blank lines). */
function paragraphSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  for (const m of text.matchAll(/\n\s*\n/g)) {
    spans.push({ start, end: m.index! });
    start = m.index! + m[0].length;
  }
  spans.push({ start, end: text.length });
  return spans;
}

/**
 * The flags and where they are. A flag stores only its place and kind; the
 * passage shown here is read from the paper's final version in this page.
 */
function PrivacyFlags({ flags, text, busy, onResolve }: {
  flags: PrivacyFlagRow[];
  text: string;
  busy: boolean;
  onResolve: (flagId: string, status: 'cleared' | 'fixed') => void;
}) {
  const spans = useMemo(() => paragraphSpans(text), [text]);
  return (
    <ul className="space-y-4">
      {flags.map((f) => {
        const p = f.location ? spans[f.location.paragraph - 1] : undefined;
        // Rule flags give characters in the whole paper; show the mark only if it lies in this paragraph.
        const from = f.location?.start;
        const to = from != null && f.location?.length != null ? from + f.location.length : null;
        const mark = p && from != null && to != null && from >= p.start && to <= p.end ? { from, to } : null;
        return (
          <li key={f.id} className={`text-sm border-l-4 pl-3 ${f.status === 'open' ? 'border-red-400' : 'border-green-400'}`}>
            <p className="font-semibold text-ink">
              {f.location ? `Paragraph ${f.location.paragraph} · ` : ''}{CATEGORY_LABEL[f.category] ?? f.category}
              <span className="font-normal text-muted"> · found by {f.source === 'rules' ? 'the rules' : 'the AI check'}</span>
              {f.status !== 'open' && <span className="ml-2 text-green-700">{f.status === 'cleared' ? 'Cleared' : 'Fixed'}</span>}
            </p>
            {p && (
              <p className="mt-1 whitespace-pre-wrap font-serif bg-gray-50 px-3 py-2 rounded max-h-48 overflow-y-auto">
                {mark ? (
                  <>
                    {text.slice(p.start, mark.from)}
                    <mark className="bg-red-200 rounded px-0.5">{text.slice(mark.from, mark.to)}</mark>
                    {text.slice(mark.to, p.end)}
                  </>
                ) : text.slice(p.start, p.end)}
              </p>
            )}
            {f.status === 'open' && (
              <div className="flex gap-2 mt-2">
                <button disabled={busy} onClick={() => onResolve(f.id, 'cleared')} className="btn-ghost px-3 py-1.5 text-xs disabled:opacity-50">
                  Not a problem
                </button>
                <button disabled={busy} onClick={() => onResolve(f.id, 'fixed')} className="btn-ghost px-3 py-1.5 text-xs disabled:opacity-50">
                  Fixed in my edit
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white rounded-[14px] border border-rule shadow-soft p-5 mb-5">
      <h2 className="font-bold text-navy mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Detail({ id, onDone }: { id: string; onDone: (message: string) => void }) {
  const [data, setData] = useState<FinalCheckDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<VersionStage | ''>('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await adminService.getFinalCheckDetail(id));
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load this paper'));
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [load]);

  const releasable = useMemo(() => {
    const v = data?.versions ?? [];
    return v.find((x) => x.stage === 'supervisor-edit') ?? v.find((x) => x.stage === 'final') ?? null;
  }, [data]);
  const shown = data?.versions.find((v) => v.stage === (stage || releasable?.stage)) ?? null;

  const act = async (fn: () => Promise<unknown>, fallback: string, done?: string) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      if (done) onDone(done);
      else await load();
    } catch (err) {
      setError(apiErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return error
      ? <p className="p-4 rounded-xl bg-red-100 text-sm text-red-700">{error}</p>
      : <PanelSkeleton label="Loading the held paper" items={4} className="bg-white rounded-[14px] border border-rule p-6" />;
  }

  const { paper } = data;
  const failed = paper.final_check_reasons.some((r) => r.code === 'pipeline_failed');
  const openIssues = data.reviewRounds.flatMap((r) => r.suggestions.filter((s) => s.severity === 'high' && s.fix !== 'applied'));
  const changes = data.reviewRounds.flatMap((r) => r.suggestions.filter((s) => s.fix === 'applied').map((s) => ({ ...s, round: r.round })));
  const report = paper.citation_report;
  const flags = data.privacyFlags ?? [];
  const openFlags = flags.filter((f) => f.status === 'open').length;
  // Flags point into the version they were found in: the latest final one (versions come oldest first).
  const flaggedText = [...data.versions].reverse().find((v) => v.stage === 'final')?.student_copy ?? '';

  return (
    <>
      <Section title={paper.topic || 'Untitled'}>
        <p className="text-sm text-muted mb-3">
          {[paper.course, paper.institution_name, paper.programme].filter(Boolean).join(' · ')} · held {fmt(paper.held_at)}
        </p>
        <ReasonChips reasons={paper.final_check_reasons} />
        {error && <p className="mt-3 p-3 rounded-xl bg-red-100 text-sm text-red-700">{error}</p>}
        {openFlags > 0 && (
          <p className="mt-3 text-xs text-red-700">Clear or fix every privacy flag before you release this paper ({openFlags} open).</p>
        )}
        <div className="flex flex-wrap gap-2 mt-4">
          <button
            disabled={busy || !releasable?.student_copy || openFlags > 0}
            onClick={() => {
              if (window.confirm('Release this paper to the student? They can read and download it straight away.')) {
                void act(() => adminService.releasePaper(id), 'Could not release this paper', 'Released to the student.');
              }
            }}
            className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
          >
            Release{releasable?.stage === 'supervisor-edit' ? ' your edit' : ''}
          </button>
          <button
            disabled={busy || !releasable?.student_copy}
            onClick={() => { setDraft(releasable?.student_copy ?? ''); setEditing(true); }}
            className="btn-ghost px-4 py-2 text-sm disabled:opacity-50"
          >
            Edit before release
          </button>
          {failed && (
            <button
              disabled={busy}
              onClick={() => void act(() => adminService.retryHeldPaper(id), 'Could not retry this paper', 'Queued again. Finished steps are reused.')}
              className="btn-ghost px-4 py-2 text-sm disabled:opacity-50"
            >
              Retry generation
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => {
              if (window.confirm('Refund the student and close this paper? The paper will not be released.')) {
                void act(async () => {
                  const r = await adminService.refundHeldPaper(id);
                  onDone(r.refund === 'refunded' ? 'Refunded to the student’s wallet.' : 'Closed. The student had not been charged.');
                }, 'Could not refund this paper');
              }
            }}
            className="px-4 py-2 text-sm rounded-full border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            Refund
          </button>
        </div>
      </Section>

      {editing && (
        <Section title="Edit the student copy">
          <p className="text-xs text-muted mb-2">This is the text the student will get. Saving keeps it as your edit; Release sends it.</p>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="w-full h-[60vh] p-3 border rounded-[10px] font-serif text-sm leading-relaxed"
          />
          <div className="flex gap-2 mt-3">
            <button
              disabled={busy || !draft.trim()}
              onClick={() => void act(async () => { await adminService.saveFinalCheckEdit(id, draft); setEditing(false); await load(); }, 'Could not save the edit')}
              className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
            >
              Save edit
            </button>
            <button onClick={() => setEditing(false)} className="btn-ghost px-4 py-2 text-sm">Cancel</button>
          </div>
        </Section>
      )}

      {flags.length > 0 && (
        <Section title={`Privacy flags (${openFlags} open of ${flags.length})`}>
          <p className="text-xs text-muted mb-3">
            Each flag is something that could identify a real person or place. Change the text with “Edit before release”, then mark it fixed,
            or mark it “Not a problem”.
          </p>
          <PrivacyFlags
            flags={flags}
            text={flaggedText}
            busy={busy}
            onResolve={(flagId, status) => void act(() => adminService.resolvePrivacyFlag(id, flagId, status), 'Could not update this flag')}
          />
        </Section>
      )}

      <Section title={`Open review issues (${openIssues.length})`}>
        {openIssues.length === 0 ? <p className="text-sm text-muted">None.</p> : (
          <ul className="space-y-3">
            {openIssues.map((s) => (
              <li key={s.id} className="text-sm border-l-4 border-amber-400 pl-3">
                <p className="font-semibold text-ink">{s.section} · {s.type} · {FIX_LABEL[s.fix]}</p>
                <p className="text-muted">{s.reason}</p>
                <p className="mt-1"><span className="font-semibold">Passage:</span> {s.original}</p>
                <p><span className="font-semibold">Suggested:</span> {s.suggested}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Citation report">
        {!report ? <p className="text-sm text-muted">No report was saved.</p> : (
          <div className="text-sm space-y-2">
            <p>{report.verified} of {report.total_citations} cited works checked against the library.</p>
            {report.orphan_in_text.length > 0 && (
              <p className="text-red-700">Cited but not in the library: {report.orphan_in_text.join(', ')}</p>
            )}
            {report.unused_references.length > 0 && (
              <p className="text-muted">In the library but never cited: {report.unused_references.join('; ')}</p>
            )}
          </div>
        )}
        {data.claims.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-3 py-2 text-left font-medium text-gray-500">Claim</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-500">Section</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-500">Outcome</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-500">Keys</th>
                </tr>
              </thead>
              <tbody>
                {data.claims.map((c) => (
                  <tr key={c.id} className="border-t align-top">
                    <td className="px-3 py-2">{c.text || c.id}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{c.section}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {c.action === 'cite' ? 'Cited' : c.action === 'soften' ? 'Softened' : <span className="text-amber-800 font-semibold">Left out</span>}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{c.keys.join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={`Changes made in review (${changes.length})`}>
        {changes.length === 0 ? <p className="text-sm text-muted">No changes were applied.</p> : (
          <ul className="space-y-3">
            {changes.map((s) => (
              <li key={`${s.round}-${s.id}`} className="text-sm">
                <p className="font-semibold text-ink">Round {s.round} · {s.section} · {s.type} ({s.severity})</p>
                <p className="text-muted">{s.reason}</p>
                <p className="mt-1 bg-red-50 text-red-900 px-2 py-1 rounded line-through decoration-red-400/60">{s.original}</p>
                <p className="mt-1 bg-green-50 text-green-900 px-2 py-1 rounded">{s.replacement ?? s.suggested}</p>
              </li>
            ))}
          </ul>
        )}
        {data.reviewRounds.some((r) => r.error || r.notesError) && (
          <p className="mt-3 text-xs text-red-700">
            {data.reviewRounds.map((r) => [r.notesError && `Round ${r.round} notes: ${r.notesError}`, r.error && `Round ${r.round}: ${r.error}`].filter(Boolean).join(' · ')).filter(Boolean).join(' · ')}
          </p>
        )}
      </Section>

      <Section title="Versions">
        <div className="flex flex-wrap gap-2 mb-3">
          {data.versions.map((v) => (
            <button
              key={v.stage}
              onClick={() => setStage(v.stage)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium ${shown?.stage === v.stage ? 'bg-brand text-white' : 'bg-gray-100 text-gray-700'}`}
            >
              {STAGE_LABEL[v.stage]} · {fmt(v.created_at)}
            </button>
          ))}
        </div>
        {shown ? (
          <pre className="whitespace-pre-wrap font-serif text-sm leading-relaxed max-h-[60vh] overflow-y-auto bg-gray-50 p-4 rounded-[10px]">
            {shown.student_copy ?? shown.content}
          </pre>
        ) : <p className="text-sm text-muted">No versions were saved.</p>}
      </Section>

      <Section title={`Source library (${data.library.length})`}>
        <ul className="text-sm space-y-1.5">
          {data.library.map((s) => (
            <li key={s.key}>
              <span className="font-mono text-xs text-muted mr-2">@{s.key}</span>
              {s.authors.slice(0, 3).join(', ')}{s.authors.length > 3 ? ' et al.' : ''} ({s.year ?? 'n.d.'}). {s.title}
              <span className="text-xs text-muted"> · {s.status}{s.support.length ? ` · supports ${s.support.length} claim${s.support.length > 1 ? 's' : ''}` : ' · methods text'}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

export default function AdminFinalCheck() {
  const [papers, setPapers] = useState<FinalCheckPaper[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPapers((await adminService.getFinalCheck()).papers);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the final check'));
      setPapers([]);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [load]);

  return (
    <AdminLayout>
      <p className="eyebrow mb-2">Admin</p>
      <h1 className="text-2xl font-bold mb-2 text-navy">Final check</h1>
      <p className="text-sm text-muted mb-6">Every new-pipeline paper, and every generated care study the privacy check flagged, waits here. The student sees “In final check” and gets the paper only when you release it.</p>
      {notice && <p className="mb-4 p-3 rounded-xl bg-green-50 border border-green-200 text-sm text-green-800">{notice}</p>}

      {selected ? (
        <>
          <button onClick={() => setSelected(null)} className="text-sm text-muted hover:text-navy font-medium mb-4">← All held papers</button>
          <Detail
            key={selected}
            id={selected}
            onDone={(message) => { setNotice(message); setSelected(null); void load(); }}
          />
        </>
      ) : papers === null ? (
        <RowListSkeleton label="Loading held papers" />
      ) : (
        <>
          {error && <p className="mb-4 p-3 rounded-xl bg-red-100 text-sm text-red-700">{error}</p>}
          {papers.length === 0 ? (
            <div className="bg-white rounded-[14px] border border-rule p-10 text-center text-muted">No papers are waiting.</div>
          ) : (
            <div className="bg-white rounded-[14px] border border-rule shadow-soft overflow-x-auto">
              <table className="w-full min-w-[760px]">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Paper</th>
                    <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Held since</th>
                    <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Look at</th>
                  </tr>
                </thead>
                <tbody>
                  {papers.map((p) => (
                    <tr key={p.id} className="border-t hover:bg-gray-50 align-top">
                      <td className="px-4 py-3">
                        <button onClick={() => { setNotice(''); setSelected(p.id); }} className="font-medium text-left text-navy hover:text-brand">
                          {p.topic || 'Untitled'}
                        </button>
                        <div className="text-xs text-muted">Student {p.user_id.slice(0, 8)}...</div>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-500 whitespace-nowrap">{fmt(p.held_at)}</td>
                      <td className="px-4 py-3"><ReasonChips reasons={p.final_check_reasons} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </AdminLayout>
  );
}
