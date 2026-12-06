import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { paperService } from '../services/apiService';
import AppShell from '../components/layout/AppShell';
import DownloadDisclosureModal from '../components/papers/DownloadDisclosureModal';
import PaperStatusBadge from '../components/papers/PaperStatusBadge';
import ReferenceCheck from '../components/papers/ReferenceCheck';
import WriteOwnVersion from '../components/papers/WriteOwnVersion';
import ReviewRequestDialog from '../components/reviews/ReviewRequestDialog';
import { ArrowLeft, BookOpen, Download, FileSearch, GraduationCap } from 'lucide-react';
import type { Paper } from '../types';
import { isGenerating, isHeld } from '../utils/paperStatus';
import ThinkingStatus from '../components/loading/ThinkingStatus';
import { PaperDetailsSkeleton } from '../components/loading/PageSkeletons';

export default function PaperDetails() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [paper, setPaper] = useState<Paper | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showDownload, setShowDownload] = useState(false);
  const [showReview, setShowReview] = useState(false);

  useEffect(() => {
    if (!id) return;
    paperService.getPaperDetails(id)
      .then(res => setPaper(res.data))
      .catch(() => setError('Failed to load paper details'))
      .finally(() => setLoading(false));
  }, [id]);

  // Keep the status fresh while the paper is still generating.
  const inProgress = !!paper && isGenerating(paper.status);
  useEffect(() => {
    if (!id || !inProgress) return;
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      paperService.getPaperDetails(id).then(res => setPaper(res.data)).catch(() => {});
    }, 10000);
    return () => clearInterval(interval);
  }, [id, inProgress]);

  const backLink = (
    <button onClick={() => navigate('/dashboard')} className="text-sm text-muted hover:text-navy font-medium inline-flex items-center gap-1.5 mb-6">
      <ArrowLeft size={15} /> Back to dashboard
    </button>
  );

  if (loading) {
    return (
      <AppShell>
        {backLink}
        <PaperDetailsSkeleton />
      </AppShell>
    );
  }
  if (error || !paper) {
    return (
      <AppShell>
        {backLink}
        <div className="bg-white rounded-[14px] border border-rule p-10 text-center">
          <p className="font-bold text-navy mb-1">{error ? 'Something went wrong' : 'Paper not found'}</p>
          <p className="text-sm text-muted">{error || 'This paper may have been removed, or the link is wrong.'}</p>
        </div>
      </AppShell>
    );
  }

  const isCareStudy = paper.document_type === 'care_study';
  const details = [
    { label: 'Type', value: isCareStudy ? 'Maternity care study' : 'Research project' },
    { label: 'Institution', value: paper.institution_name },
    { label: 'Programme', value: paper.programme },
    { label: 'Supervisor', value: paper.supervisor_name },
    ...(isCareStudy ? [] : [{ label: 'Target words', value: (paper.target_word_count || 12000).toLocaleString() }]),
  ];

  return (
    <AppShell>
      {backLink}

      <div className="bg-white rounded-[14px] border border-rule p-6 sm:p-8 shadow-soft">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-2">
          <h1 className="text-2xl font-bold text-navy">{paper.topic}</h1>
          <PaperStatusBadge status={paper.status} className="shrink-0 self-start" />
        </div>
        <p className="text-muted mb-6">{[paper.course, new Date(paper.created_at).toLocaleDateString()].filter(Boolean).join(' · ')}</p>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 mb-6 text-sm">
          {details.map((d) => (
            <div key={d.label}>
              <dt className="text-muted">{d.label}</dt>
              <dd className="font-semibold text-ink">{d.value || '—'}</dd>
            </div>
          ))}
        </dl>

        {inProgress && (
          <div className="mb-6 p-4 rounded-xl bg-brand-mist border border-brand-soft text-sm">
            <p className="font-bold text-navy mb-2">Your study draft is being written</p>
            <ThinkingStatus step={paper.progress_step} since={paper.created_at} />
            <p className="mt-2 text-xs text-muted">This page updates automatically. You can leave it and come back.</p>
          </div>
        )}
        {isHeld(paper.status) && (
          <div className="mb-6 p-4 rounded-xl bg-blue-50 border border-blue-200 text-sm">
            <p className="font-bold text-blue-800">Your study draft is written and in a final check</p>
            <p className="text-blue-800">
              Our team checks every draft before it is released. You can read and download it here once the check is done.
            </p>
          </div>
        )}
        {paper.status === 'failed' && (
          <div className="mb-6 p-4 rounded-xl bg-red-100 text-sm text-red-700">
            {paper.progress_step || 'Generation failed.'} Contact hello@researchpadi.com if you need help.
          </div>
        )}
        {paper.status === 'completed' && (
          <div className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-ink flex gap-2.5">
            <BookOpen size={16} className="text-amber-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <span className="font-bold">This is an AI-written study draft.</span> Use it to understand your topic and plan your work,
              then write your paper in your own words. Don't submit it as your own work.
            </p>
          </div>
        )}

        {paper.abstract && (
          <div className="mb-6">
            <h3 className="font-bold text-navy mb-2">Abstract</h3>
            <p className="text-sm text-muted leading-relaxed">{paper.abstract}</p>
          </div>
        )}

        {paper.status === 'completed' && (
          <div className="mb-6">
            <ReferenceCheck paper={paper} />
          </div>
        )}

        {paper.status === 'completed' && (
          <div className="flex flex-wrap gap-3">
            <WriteOwnVersion paperId={paper.id} />
            <button onClick={() => navigate(`/papers/${paper.id}/review`)} className="btn-ghost px-5 py-3 text-sm inline-flex items-center gap-2">
              <FileSearch size={16} /> Read study draft
            </button>
            <button onClick={() => setShowDownload(true)} className="btn-ghost px-5 py-3 text-sm inline-flex items-center gap-2">
              <Download size={16} /> Download
            </button>
            <button onClick={() => setShowReview(true)} className="btn-ghost px-5 py-3 text-sm inline-flex items-center gap-2">
              <GraduationCap size={16} /> Request supervisor review
            </button>
          </div>
        )}
      </div>
      {showReview && id && (
        <ReviewRequestDialog
          sourceType="paper"
          sourceId={id}
          onClose={() => setShowReview(false)}
          onSubmitted={() => navigate('/reviews')}
        />
      )}
      {showDownload && id && (
        <DownloadDisclosureModal
          paperId={id}
          topic={paper.topic}
          onClose={() => setShowDownload(false)}
        />
      )}
    </AppShell>
  );
}
