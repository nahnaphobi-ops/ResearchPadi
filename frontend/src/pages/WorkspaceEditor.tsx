import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useEditor, type JSONContent } from '@tiptap/react';
import { workspaceService } from '../services/workspaceService';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import FormatCheckDialog from '../components/workspace/format/FormatCheckDialog';
import { useAuthStore } from '../store/useAuthStore';
import { WorkspaceHeader } from '../components/workspace/WorkspaceHeader';
import { EditorArea } from '../components/workspace/EditorArea';
import { SidePanel } from '../components/workspace/SidePanel';
import { StatusBar } from '../components/workspace/StatusBar';
import FindReplace from '../components/workspace/FindReplace';
import Ribbon from '../components/workspace/ribbon/Ribbon';
import { workspaceExtensions } from '../components/workspace/editorSetup';
import { MARGINS, PAGE_SIZES, loadPageSettings, pageDimensions, savePageSettings, type PageSettings } from '../components/workspace/pageLayout';
import InlineAI from '../components/workspace/inlineAI/InlineAI';
import RequestReviewModal from '../components/workspace/review/RequestReviewModal';
import type { WorkspacePanel } from '../components/workspace/panels';
import { Autocomplete, dismissSuggestion } from '../components/workspace/autocomplete/Autocomplete';
import { useWorkspacePlan } from '../hooks/useWorkspacePlan';
import ShareDialog from '../components/workspace/comments/ShareDialog';
import VersionHistory from '../components/workspace/comments/VersionHistory';
import { apiErrorCode } from '../utils/apiError';
import { DocumentSkeleton } from '../components/loading/PageSkeletons';
import { colorFor, editorKey, joinLive, leaveLive, liveExtensions, othersHere, seedWhenSynced, type Live, type LiveUser } from '../components/workspace/collab/live';

const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

export default function WorkspaceEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { activeSession, setActiveSession, updateSessionContent } = useWorkspaceStore();
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [searchParams] = useSearchParams();
  // ?panel=feedback (from the Reviews page or the review-ready SMS) opens that panel.
  const [sidePanel, setSidePanel] = useState<WorkspacePanel | null>(() => {
    const p = searchParams.get('panel');
    return p === 'feedback' || p === 'sources' || p === 'data' || p === 'comments' || p === 'citations' || p === 'ai' || p === 'draft' ? p : null;
  });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [formatOpen, setFormatOpen] = useState(false);
  const profileInstitution = useAuthStore((state) => state.user?.institution_type);
  const [reviewRefreshKey, setReviewRefreshKey] = useState(0);
  const [aiSelectedText, setAiSelectedText] = useState('');
  const [fullDocText, setFullDocText] = useState('');
  const [wordCount, setWordCount] = useState(0);
  const [selectedWords, setSelectedWords] = useState(0);
  // On phones an A4 sheet is wider than the screen, so open in Web Layout (reflowing) by default.
  const [settings, setSettings] = useState<PageSettings>(() => {
    const stored = loadPageSettings();
    return typeof window !== 'undefined' && window.innerWidth < 768 ? { ...stored, view: 'web' } : stored;
  });
  const [pageMetrics, setPageMetrics] = useState({ pageCount: 1, currentPage: 1 });
  const [find, setFind] = useState<'find' | 'replace' | null>(null);
  // The plan decides which tools are open; the API checks again on every call.
  const { plan, limits } = useWorkspacePlan();
  const isPremium = plan === 'premium';
  const scrollRef = useRef<HTMLDivElement>(null);
  const savedHtmlRef = useRef<string | null>(null);
  // The latest text, for rebuilding the editor when the document goes live or stops being live.
  const htmlRef = useRef('');

  // Live co-writing: on while the document has an edit link. The editor waits
  // for the live copy before it takes typing, so nothing typed is lost.
  const [collaborative, setCollaborative] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const [others, setOthers] = useState<LiveUser[]>([]);
  const authUser = useAuthStore((state) => state.user);
  const me = useMemo(() => ({ name: authUser?.full_name || 'Writer', color: colorFor(authUser?.id || 'me') }), [authUser]);
  useEffect(() => {
    if (!collaborative || !id) return;
    const joined = joinLive(id, { onDenied: (reason) => setError(`Live editing is unavailable: ${reason}`) });
    const ready = () => setLive(joined);
    const people = () => setOthers(othersHere(joined));
    joined.provider.on('synced', ready);
    joined.provider.on('awarenessChange', people);
    const slow = window.setTimeout(() => { if (!joined.provider.isSynced) setError("Can't reach live editing yet. Your text is safe; check your connection or reload."); }, 15_000);
    return () => {
      window.clearTimeout(slow);
      joined.provider.off('synced', ready);
      joined.provider.off('awarenessChange', people);
      setLive((cur) => (cur === joined ? null : cur));
      setOthers([]);
      leaveLive(joined);
    };
  }, [collaborative, id]);

  const updateSettings = useCallback((patch: Partial<PageSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      savePageSettings(next);
      return next;
    });
  }, []);

  const notify = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Set when today's autocomplete allowance runs out; it stays off until the page is reloaded.
  const [autocompleteStopped, setAutocompleteStopped] = useState(false);
  const fetchSuggestion = useCallback(async ({ before, after }: { before: string; after: string }, signal: AbortSignal) => {
    try {
      const { data } = await workspaceService.autocomplete({ sessionId: id, before, after }, signal);
      if (data.remaining === 0) {
        setAutocompleteStopped(true);
        notify("That was today's last free autocomplete. More at midnight (GMT), or upgrade for unlimited.");
      }
      return data.suggestion;
    } catch (err) {
      const code = apiErrorCode(err);
      if (code === 'AUTOCOMPLETE_LIMIT' || code === 'AI_LIMIT') {
        setAutocompleteStopped(true);
        notify(apiErrorMessage(err, "You've reached today's autocomplete limit."));
      }
      return null;
    }
  }, [id, notify]);

  const editor = useEditor({
    extensions: [...workspaceExtensions({ collaborative: !!live }), Autocomplete, ...(live ? liveExtensions(live, me) : [])],
    // A live editor takes its text from the live copy.
    content: live ? undefined : activeSession?.content || '',
    editable: !collaborative || !!live,
    editorProps: {
      attributes: {
        class: 'focus:outline-none',
        spellcheck: 'true',
      },
    },
    onUpdate: ({ editor }) => {
      htmlRef.current = editor.getHTML();
      updateSessionContent(htmlRef.current);
      const text = editor.getText();
      setWordCount(countWords(text));
      setFullDocText(text);
    },
    onSelectionUpdate: ({ editor }) => {
      const { from, to } = editor.state.selection;
      const selected = from !== to ? editor.state.doc.textBetween(from, to, ' ') : '';
      setAiSelectedText(selected);
      setSelectedWords(selected ? countWords(selected) : 0);
    },
  }, [live, collaborative]);

  // The first one into a new live document brings the saved text with them.
  useEffect(() => {
    if (live && editor) seedWhenSynced(live, editor, () => htmlRef.current);
  }, [live, editor]);

  // Browser spellcheck follows the Review > Spelling toggle. setOptions is safe
  // before the editor view mounts (it is applied when the view is created).
  useEffect(() => {
    if (!editor) return;
    editor.setOptions({
      editorProps: {
        attributes: { class: 'focus:outline-none', spellcheck: settings.spellcheck ? 'true' : 'false' },
      },
    });
  }, [editor, settings.spellcheck]);

  // Autocomplete reads these on every pause; switching it off removes a suggestion already showing.
  useEffect(() => {
    // A destroyed editor (React remounting in development) has no storage left.
    const storage = editor?.storage.autocomplete;
    if (!editor || !storage) return;
    Object.assign(storage, { enabled: settings.autocomplete && !autocompleteStopped, fetchSuggestion });
    // Running out of today's allowance leaves the last suggestion showing.
    if (!settings.autocomplete) dismissSuggestion(editor);
  }, [editor, settings.autocomplete, autocompleteStopped, fetchSuggestion]);

  // Load session — only run once on mount (not when editor changes)
  const editorRef = useRef(editor);
  useEffect(() => { editorRef.current = editor; }, [editor]);
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!id || loadedRef.current) return;
    loadedRef.current = true;
    const loadSession = async () => {
      try {
        const res = await workspaceService.getSession(id);
        setActiveSession(res.data);
        savedHtmlRef.current = res.data.content || '';
        htmlRef.current = res.data.content || '';
        // A live document's text comes from the live copy once connected.
        if (res.data.collaborative) {
          setCollaborative(true);
          return;
        }
        const trySetContent = () => {
          const ed = editorRef.current;
          if (ed && res.data.content && ed.getHTML() !== res.data.content) {
            ed.commands.setContent(res.data.content);
            const text = ed.getText();
            setWordCount(countWords(text));
            setFullDocText(text);
          } else if (!ed) {
            setTimeout(trySetContent, 100);
          }
        };
        trySetContent();
      } catch (err) {
        console.error('Failed to load session:', err);
        if (apiErrorStatus(err) === 403) navigate('/subscribe');
        else setError(apiErrorMessage(err, 'Failed to load session'));
      }
    };
    loadSession();
  }, [id, setActiveSession, navigate]);

  const save = useCallback(async (manual: boolean) => {
    if (!id || !editor) return;
    const html = editor.getHTML();
    if (!manual && html === savedHtmlRef.current) return; // nothing changed since the last save
    setSaving(true);
    if (manual) setError('');
    try {
      await workspaceService.updateSession(id, { content: html });
      savedHtmlRef.current = html;
      setLastSaved(new Date());
    } catch (err) {
      if (manual) setError(apiErrorMessage(err, 'Failed to save'));
    } finally {
      setSaving(false);
    }
  }, [id, editor]);

  // Auto-save every 30s when there are changes.
  useEffect(() => {
    if (!id || !activeSession) return;
    const interval = setInterval(() => { void save(false); }, 30000);
    return () => clearInterval(interval);
  }, [id, activeSession, save]);

  const handleSave = useCallback(() => { void save(true); }, [save]);

  const handleInsertAIContent = useCallback((text: string) => {
    if (!editor) return;
    editor.chain().focus().insertContent(text).run();
  }, [editor]);

  // The exporters (docx, jszip) load on the first export, not with the editor.
  const exportFailed = useCallback(() => setError("Couldn't prepare the download. Check your connection and try again."), []);

  const handleExportDocx = useCallback(() => {
    if (!editor || !activeSession) return;
    const html = editor.getHTML();
    import('../utils/exportDocx').then((m) => m.exportToDocx(html, activeSession.title || 'Untitled')).catch(exportFailed);
  }, [editor, activeSession, exportFailed]);

  const handleExportLatex = useCallback(() => {
    if (!editor || !activeSession) return;
    const html = editor.getHTML();
    import('../utils/exportLatex').then((m) => m.exportToLatex(html, activeSession.title || 'Untitled')).catch(exportFailed);
  }, [editor, activeSession, exportFailed]);

  const handleInsertToc = useCallback(() => {
    if (!editor) return;
    const headings: { level: number; text: string }[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'heading' && node.textContent.trim()) {
        headings.push({ level: Number(node.attrs.level), text: node.textContent.trim() });
      }
      return node.type.name !== 'heading';
    });
    if (headings.length === 0) {
      notify('No headings found. Use the Heading styles (Home › Styles) for chapter and section titles first.');
      return;
    }
    const toc: JSONContent[] = [
      { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [{ type: 'text', text: 'Table of Contents' }] },
      ...headings.map((h) => ({
        type: 'paragraph',
        attrs: { indent: Math.max(0, h.level - 1) },
        content: [{ type: 'text', text: h.text }],
      })),
      { type: 'pageBreak' },
    ];
    editor.chain().focus().insertContent(toc).run();
  }, [editor, notify]);

  const handlePrint = useCallback(() => window.print(), []);

  const handleFitWidth = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const { width } = pageDimensions(settings);
    const available = scroller.clientWidth - 48;
    updateSettings({ zoom: Math.max(50, Math.min(200, Math.floor((available / width) * 100))) });
  }, [settings, updateSettings]);

  // Word keyboard shortcuts that the browser would otherwise take.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 's') { e.preventDefault(); handleSave(); }
      else if (key === 'f') { e.preventDefault(); setFind('find'); }
      else if (key === 'h') { e.preventDefault(); setFind('replace'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  const togglePanel = useCallback((panel: WorkspacePanel) => {
    setSidePanel((cur) => (cur === panel ? null : panel));
  }, []);

  if (!activeSession && !error) {
    return <DocumentSkeleton office />;
  }

  const margins = MARGINS[settings.margins];
  const hasStudyDraft = Array.isArray(activeSession?.uploaded_materials)
    && activeSession.uploaded_materials.some((m) => (m as { type?: string })?.type === 'study_draft');

  return (
    <div className="h-screen flex flex-col bg-[#f3f2f1] workspace-shell">
      {/* Print with the chosen paper size and margins. */}
      <style>{`@media print { @page { size: ${PAGE_SIZES[settings.size].css} ${settings.orientation}; margin: ${margins.top}px ${margins.right}px ${margins.bottom}px ${margins.left}px; } }`}</style>

      <WorkspaceHeader
        key={`WorkspaceHeader-${editorKey(editor)}`}
        editor={editor}
        lastSaved={lastSaved}
        saving={saving}
        onSave={handleSave}
        sidePanel={sidePanel}
        onTogglePanel={togglePanel}
        hasStudyDraft={hasStudyDraft}
        onShare={() => setShareOpen(true)}
        live={collaborative ? { connected: !!live, others } : null}
      />

      {editor && (
        <Ribbon
          key={`Ribbon-${editorKey(editor)}`}
          editor={editor}
          settings={settings}
          onSettingsChange={updateSettings}
          pageCount={pageMetrics.pageCount}
          onSave={handleSave}
          onExportDocx={handleExportDocx}
          onExportLatex={handleExportLatex}
          onFormatCheck={() => setFormatOpen(true)}
          onPrint={handlePrint}
          onInsertToc={handleInsertToc}
          onOpenFind={setFind}
          onOpenPanel={(panel) => setSidePanel(panel)}
          onRequestReview={() => setReviewOpen(true)}
          onShare={() => setShareOpen(true)}
          onVersionHistory={() => setHistoryOpen(true)}
          onTogglePanel={() => setSidePanel((cur) => (cur ? null : 'ai'))}
          onFitWidth={handleFitWidth}
          onBack={() => navigate('/workspace')}
          notify={notify}
          lastSaved={lastSaved}
        />
      )}

      {error && (
        <div role="alert" className="px-4 py-2 bg-[#fde7e9] text-[#a4262c] text-sm shrink-0 flex items-center justify-between gap-3 no-print">
          <span>{error}</span>
          <button onClick={() => setError('')} className="hover:underline text-xs font-semibold" aria-label="Dismiss error">Dismiss</button>
        </div>
      )}

      <div className="flex-1 flex min-h-0 relative">
        <EditorArea
          key={`EditorArea-${editorKey(editor)}`}
          editor={editor}
          settings={settings}
          onPageMetrics={setPageMetrics}
          scrollRef={scrollRef}
        >
          {editor && find && (
            <FindReplace
              editor={editor}
              mode={find}
              onModeChange={setFind}
              onClose={() => setFind(null)}
              notify={notify}
            />
          )}
        </EditorArea>
        {editor && (
          <InlineAI
            key={`InlineAI-${editorKey(editor)}`}
            editor={editor}
            isPremium={isPremium}
            docTitle={activeSession?.title}
            sessionId={id}
            onOpenCitations={() => setSidePanel('citations')}
          />
        )}
        <SidePanel
          key={`SidePanel-${editorKey(editor)}`}
          editor={editor}
          sidePanel={sidePanel}
          setSidePanel={setSidePanel}
          sessionId={id || ''}
          aiSelectedText={aiSelectedText}
          fullDocText={fullDocText}
          onInsertAIContent={handleInsertAIContent}
          plan={plan}
          maxSources={limits.sourcesPerDocument}
          onRequestReview={() => setReviewOpen(true)}
          reviewRefreshKey={reviewRefreshKey}
          hasStudyDraft={hasStudyDraft}
          onShare={() => setShareOpen(true)}
        />
        {shareOpen && id && (
          <ShareDialog
            sessionId={id}
            onClose={() => setShareOpen(false)}
            onLiveChange={(on) => {
              if (on === collaborative) return;
              if (editor) htmlRef.current = editor.getHTML();
              if (on) void save(true);
              setCollaborative(on);
              notify(on ? 'Live editing is on: people with the edit link can write with you.' : 'Live editing is off.');
            }}
          />
        )}
        {formatOpen && editor && (
          <FormatCheckDialog editor={editor} institutionType={activeSession?.institution_type || profileInstitution} onClose={() => setFormatOpen(false)} />
        )}
        {historyOpen && id && (
          <VersionHistory
            sessionId={id}
            onBeforeChange={() => save(true)}
            onRestored={(content) => {
              editor?.commands.setContent(content);
              savedHtmlRef.current = content;
              updateSessionContent(content);
              notify('Version restored. Your previous text was kept in the version history.');
            }}
            onClose={() => setHistoryOpen(false)}
          />
        )}
        {reviewOpen && editor && (
          <RequestReviewModal
            editor={editor}
            sessionId={id || ''}
            isPremium={isPremium}
            onBeforeSubmit={() => save(true)}
            onClose={() => setReviewOpen(false)}
            onSubmitted={() => {
              setReviewOpen(false);
              setReviewRefreshKey((k) => k + 1);
              setSidePanel('feedback');
              notify('Review requested. You will get an SMS when the feedback is ready.');
            }}
          />
        )}
        {toast && (
          <div role="status" className="absolute left-1/2 -translate-x-1/2 bottom-4 z-50 max-w-[90%] bg-[#323130] text-white text-[12.5px] px-4 py-2 rounded shadow-lg no-print">
            {toast}
          </div>
        )}
      </div>

      <StatusBar
        currentPage={pageMetrics.currentPage}
        pageCount={pageMetrics.pageCount}
        wordCount={wordCount}
        selectedWords={selectedWords}
        settings={settings}
        onSettingsChange={updateSettings}
      />
    </div>
  );
}
