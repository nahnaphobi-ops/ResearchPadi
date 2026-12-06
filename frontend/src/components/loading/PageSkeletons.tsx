import { LoadingRegion, Skeleton, SkeletonText } from './Skeleton';

/**
 * Skeletons shaped like the pages they stand in for, so the layout does not
 * jump when the content arrives.
 */

/** The app before a page's code has loaded: a top bar, a heading and a few cards. */
export function AppPageSkeleton() {
  return (
    <LoadingRegion label="Loading the page" className="min-h-screen bg-white">
      <div className="h-16 border-b border-rule px-5 flex items-center justify-between">
        <Skeleton className="h-7 w-36" />
        <div className="hidden sm:flex gap-3">
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>
      <div className="max-w-6xl mx-auto px-5 py-10">
        <Skeleton className="h-3 w-24 mb-3" />
        <Skeleton className="h-9 w-72 max-w-full mb-3" />
        <Skeleton className="h-4 w-96 max-w-full mb-9" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-[14px] border border-rule p-6">
              <Skeleton className="h-5 w-2/3 mb-4" />
              <SkeletonText lines={3} />
            </div>
          ))}
        </div>
      </div>
    </LoadingRegion>
  );
}

/** The dashboard's papers table: topic and date, status, actions. */
export function PaperListSkeleton({ label = 'Loading your papers', rows = 4 }: { label?: string; rows?: number }) {
  return (
    <LoadingRegion label={label}>
      <div className="hidden md:grid grid-cols-[1fr_160px_220px] gap-4 px-5 py-3 bg-navy-mist">
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-3 w-14 justify-self-end" />
      </div>
      <ul className="divide-y divide-rule">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="grid grid-cols-1 md:grid-cols-[1fr_160px_220px] gap-3 md:gap-4 md:items-center px-5 py-4">
            <div>
              <Skeleton className={`h-4 mb-2 ${i % 2 ? 'w-7/12' : 'w-9/12'}`} />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="h-6 w-24 rounded-full" />
            <div className="flex gap-2 md:justify-end">
              <Skeleton className="h-9 w-20 rounded-[10px]" />
              <Skeleton className="h-9 w-24 rounded-[10px]" />
            </div>
          </li>
        ))}
      </ul>
    </LoadingRegion>
  );
}

/** One paper's details card. */
export function PaperDetailsSkeleton() {
  return (
    <LoadingRegion label="Loading paper details" className="bg-white rounded-[14px] border border-rule p-6 sm:p-8 shadow-soft">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-3">
        <Skeleton className="h-7 w-full sm:w-2/3" />
        <Skeleton className="h-6 w-24 rounded-full" />
      </div>
      <Skeleton className="h-4 w-48 mb-7" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mb-7">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i}>
            <Skeleton className="h-3 w-20 mb-2" />
            <Skeleton className="h-4 w-40" />
          </div>
        ))}
      </div>
      <Skeleton className="h-20 w-full rounded-xl mb-6" />
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-10 w-44 rounded-[10px]" />
        <Skeleton className="h-10 w-36 rounded-[10px]" />
        <Skeleton className="h-10 w-32 rounded-[10px]" />
      </div>
    </LoadingRegion>
  );
}

/** The review page: the navy top bar, the paper, and the side panel. */
export function PaperReviewSkeleton() {
  return (
    <LoadingRegion label="Loading paper" className="min-h-screen bg-navy-mist">
      <div className="bg-navy">
        <div className="max-w-6xl mx-auto px-3 sm:px-5 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <Skeleton className="h-4 w-24 opacity-20" />
            <Skeleton className="h-4 w-64 max-w-[50%] opacity-30" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-8 w-28 rounded-[10px] opacity-20" />
            <Skeleton className="h-8 w-24 rounded-[10px] opacity-30" />
          </div>
        </div>
      </div>
      <div className="max-w-6xl mx-auto px-4 sm:px-8 py-6 grid lg:grid-cols-[1fr_320px] gap-6 items-start">
        <div className="bg-white rounded-[14px] border border-rule p-6 sm:p-10">
          <Skeleton className="h-7 w-2/3 mb-6" />
          <SkeletonText lines={5} className="mb-7" />
          <Skeleton className="h-5 w-1/2 mb-4" />
          <SkeletonText lines={6} className="mb-7" />
          <SkeletonText lines={4} />
        </div>
        <div className="space-y-4">
          {[0, 1].map((i) => (
            <div key={i} className="bg-white rounded-[14px] border border-rule p-5">
              <Skeleton className="h-4 w-32 mb-4" />
              <SkeletonText lines={3} />
            </div>
          ))}
        </div>
      </div>
    </LoadingRegion>
  );
}

/** A list of clickable rows, e.g. care studies. */
export function RowListSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <LoadingRegion label={label}>
      <ul className="space-y-3 mb-8">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="bg-white p-5 rounded-[14px] border border-rule flex items-center justify-between gap-4">
            <div className="flex-1">
              <Skeleton className={`h-4 mb-2 ${i % 2 ? 'w-5/12' : 'w-7/12'}`} />
              <Skeleton className="h-3 w-56 max-w-full" />
            </div>
            <Skeleton className="h-4 w-4" />
          </li>
        ))}
      </ul>
    </LoadingRegion>
  );
}

/** The workspace's documents: heading, then a grid of document cards. */
export function DocumentGridSkeleton() {
  return (
    <LoadingRegion label="Loading your workspace" className="max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-5 mb-9">
        <div>
          <Skeleton className="h-3 w-24 mb-3" />
          <Skeleton className="h-9 w-64 mb-3" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Skeleton className="h-11 w-40 rounded-[10px]" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="bg-white rounded-[14px] border border-rule p-6">
            <Skeleton className="h-9 w-9 rounded-lg mb-4" />
            <Skeleton className={`h-5 mb-3 ${i % 2 ? 'w-1/2' : 'w-3/4'}`} />
            <SkeletonText lines={2} className="mb-5" />
            <Skeleton className="h-3 w-28" />
          </div>
        ))}
      </div>
    </LoadingRegion>
  );
}

/** A document opening: a toolbar and a page. `office` matches the Word-style editor. */
export function DocumentSkeleton({ label = 'Opening the document', office = false }: { label?: string; office?: boolean }) {
  return (
    <LoadingRegion label={label} className={`min-h-screen ${office ? 'bg-[#f3f2f1]' : 'bg-navy-mist'}`}>
      <div className={`border-b ${office ? 'bg-white border-[#e1dfdd]' : 'bg-white border-rule'}`}>
        <div className="px-4 py-2.5 flex items-center gap-3">
          <Skeleton className="h-6 w-6 rounded" />
          <Skeleton className="h-4 w-48" />
          <div className="ml-auto flex gap-2">
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-7 w-20" />
          </div>
        </div>
        {office && (
          <div className="px-4 pb-2.5 flex gap-2 overflow-hidden">
            {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-7 w-14 shrink-0" />)}
          </div>
        )}
      </div>
      <div className="px-4 py-8">
        <div className="mx-auto max-w-[816px] bg-white border border-[#e1dfdd] shadow-soft px-8 sm:px-16 py-12">
          <Skeleton className="h-7 w-1/2 mb-8" />
          <SkeletonText lines={5} className="mb-7" />
          <SkeletonText lines={6} className="mb-7" />
          <SkeletonText lines={3} />
        </div>
      </div>
    </LoadingRegion>
  );
}

/** The care study editor: the section list and a form. */
export function SectionEditorSkeleton({ label = 'Loading care study' }: { label?: string }) {
  return (
    <LoadingRegion label={label} className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-6">
      <div className="bg-white rounded-[14px] border border-rule p-4 space-y-2.5 h-fit">
        {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className={`h-8 ${i % 3 === 1 ? 'w-9/12' : 'w-full'}`} />)}
      </div>
      <div className="bg-white rounded-[14px] border border-rule p-6 sm:p-8">
        <Skeleton className="h-7 w-1/2 mb-3" />
        <Skeleton className="h-4 w-3/4 mb-8" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="mb-6">
            <Skeleton className="h-3 w-32 mb-2" />
            <Skeleton className={`w-full rounded-[10px] ${i === 2 ? 'h-28' : 'h-11'}`} />
          </div>
        ))}
      </div>
    </LoadingRegion>
  );
}

/** An admin table: a header row and a few rows. */
export function TableSkeleton({ label, rows = 6, cols = 5 }: { label: string; rows?: number; cols?: number }) {
  return (
    <LoadingRegion label={label} className="bg-white rounded-[14px] border border-rule shadow-soft overflow-hidden">
      <div className="flex gap-4 border-b border-rule bg-navy-mist px-4 py-3">
        {Array.from({ length: cols }, (_, c) => <Skeleton key={c} className="h-3 flex-1" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-4 border-b border-rule px-4 py-3.5 last:border-b-0">
          {Array.from({ length: cols }, (_, c) => <Skeleton key={c} className={`h-3.5 flex-1 ${(r + c) % 3 === 0 ? 'max-w-[60%]' : ''}`} />)}
        </div>
      ))}
    </LoadingRegion>
  );
}

/** The admin overview: four stat cards, then two. */
export function StatCardsSkeleton() {
  const card = (key: number) => (
    <div key={key} className="bg-white p-6 rounded-[14px] border border-rule shadow-soft">
      <Skeleton className="h-3.5 w-24 mb-3" />
      <Skeleton className="h-8 w-20" />
    </div>
  );
  return (
    <LoadingRegion label="Loading the overview">
      <Skeleton className="h-3 w-16 mb-3" />
      <Skeleton className="h-7 w-56 mb-6" />
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">{[0, 1, 2, 3].map(card)}</div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">{[4, 5].map(card)}</div>
    </LoadingRegion>
  );
}

/** The plan picker: two plan cards. */
export function PlanCardsSkeleton() {
  return (
    <LoadingRegion label="Loading plans" className="grid grid-cols-1 md:grid-cols-2 gap-6">
      {[0, 1].map((i) => (
        <div key={i} className="bg-white rounded-[14px] border border-rule p-6">
          <Skeleton className="h-5 w-32 mb-3" />
          <Skeleton className="h-9 w-28 mb-5" />
          <SkeletonText lines={4} className="mb-6" />
          <Skeleton className="h-11 w-full rounded-[10px]" />
        </div>
      ))}
    </LoadingRegion>
  );
}

/** A review page: the heading, the work, and the comments column. */
export function ReviewWorkSkeleton({ label }: { label: string }) {
  return (
    <LoadingRegion label={label} className="mt-3">
      <Skeleton className="h-7 w-2/3 max-w-xl mb-2" />
      <Skeleton className="h-4 w-80 max-w-full mb-5" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="bg-white rounded-[14px] border border-rule p-6 sm:p-8">
          <SkeletonText lines={5} className="mb-6" />
          <SkeletonText lines={6} className="mb-6" />
          <SkeletonText lines={4} />
        </div>
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="bg-white rounded-[14px] border border-rule p-4">
              <Skeleton className="h-3 w-1/2 mb-2" />
              <SkeletonText lines={2} lineClassName="h-2.5" />
            </div>
          ))}
        </div>
      </div>
    </LoadingRegion>
  );
}

/** A side panel's list: a few blocks of lines. */
export function PanelSkeleton({ label, items = 3, className = '' }: { label: string; items?: number; className?: string }) {
  return (
    <LoadingRegion label={label} className={`space-y-4 ${className}`}>
      {Array.from({ length: items }, (_, i) => (
        <div key={i}>
          <Skeleton className="h-3 w-1/3 mb-2" />
          <SkeletonText lines={2} lineClassName="h-2.5" />
        </div>
      ))}
    </LoadingRegion>
  );
}
