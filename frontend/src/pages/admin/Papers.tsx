import { useEffect, useState } from 'react';
import AdminLayout from '../../components/admin/AdminLayout';
import { TableSkeleton } from '../../components/loading/PageSkeletons';
import { adminService } from '../../services/adminService';
import type { AdminPaper, Paged } from '../../types/admin';

interface PapersResponse extends Paged {
  papers: AdminPaper[];
}

export default function AdminPapers() {
  const [data, setData] = useState<PapersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    let ignore = false;
    adminService.getPapers({ status: status || undefined, page, limit: 20 })
      .then((d) => { if (!ignore) setData(d); })
      .catch(() => {})
      .finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [page, status]);

  return (
    <AdminLayout>
      <p className="eyebrow mb-2">Admin</p>
      <h1 className="text-2xl font-bold mb-6 text-navy">Papers</h1>
      <div className="flex gap-3 mb-6">
        <select
          className="p-2.5 border rounded-[10px]"
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
        >
          <option value="">All Statuses</option>
          <option value="processing">Processing</option>
          <option value="researching">Researching</option>
          <option value="drafting">Drafting</option>
          <option value="supervising">Supervising</option>
          <option value="in_final_check">In final check</option>
          <option value="held_for_privacy">Held for privacy</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      {loading ? (
        <TableSkeleton label="Loading papers" cols={7} />
      ) : (
        <>
          <div className="bg-white rounded-[14px] border border-rule shadow-soft overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">User ID</th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Title</th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Status</th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">References</th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Words</th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-500">Created</th>
                </tr>
              </thead>
              <tbody>
                {(data?.papers || []).map((paper) => (
                  <tr key={paper.id} className="border-t hover:bg-gray-50">
                    <td className="px-4 py-3 text-sm text-gray-600">{paper.user_id?.slice(0, 8)}...</td>
                    <td className="px-4 py-3 font-medium">{paper.topic || paper.title || 'Untitled'}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 rounded text-xs ${
                        paper.status === 'completed' ? 'bg-green-100 text-green-700' :
                        paper.status === 'failed' ? 'bg-red-100 text-red-700' :
                        'bg-gray-100 text-gray-700'
                      }`}>
                        {paper.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {paper.status !== 'completed' ? <span className="text-gray-400">—</span>
                        : paper.citation_status === 'needs_review' ? <span className="px-2 py-1 rounded bg-amber-100 text-amber-800 font-semibold">Needs checking</span>
                        : paper.citation_status === 'verified' ? <span className="px-2 py-1 rounded bg-green-100 text-green-700">Checked</span>
                        : <span className="px-2 py-1 rounded bg-gray-100 text-gray-600">Not checked</span>}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-500">{paper.actual_word_count || 0} / {paper.target_word_count || 0}</td>
                    <td className="px-4 py-3 text-sm text-gray-500">{new Date(paper.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-between items-center mt-4">
            <div className="text-sm text-gray-500">Page {data?.page || 1} of {data?.totalPages || 1}</div>
            <div className="flex gap-2">
              <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="btn-ghost px-3 py-1.5 text-sm disabled:opacity-50">Previous</button>
              <button disabled={page >= (data?.totalPages || 1)} onClick={() => setPage(p => p + 1)} className="btn-ghost px-3 py-1.5 text-sm disabled:opacity-50">Next</button>
            </div>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
