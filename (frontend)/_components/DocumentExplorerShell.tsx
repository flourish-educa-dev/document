'use client';

import { useState, useMemo, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  PlusIcon,
  MagnifyingGlassIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ArrowClockwiseIcon,
  CircleNotchIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import FolderTreeSidebar from './FolderTreeSidebar';
import FileExplorerToolbar from '../_partials/FileExplorerToolbar';
import FileGridView from '../_partials/FileGridView';
import FileListView from '../_partials/FileListView';
import FilePreviewModal from '../_partials/FilePreviewModal';
import UploadFileModal, { mapApiDocToFileItem } from '../_partials/UploadFileModal';
import NewFolderModal from '../_partials/NewFolderModal';
import DocumentAiAssistant from '../_partials/DocumentAiAssistant';
import MasterTemplateGrid from '../master-templates/_partials/MasterTemplateGrid';
import DocumentPrintPreviewModal from './DocumentPrintPreviewModal';
import Confirm from '@/externals/components/popups/Confirm';
import {
  DocumentChatSource,
  FolderNode,
  FileItem,
  MasterDocumentTemplate,
  StorageStats,
  ViewMode,
} from './types';
import {
  getMasterTemplates,
  deleteMasterTemplateFromStorage,
} from './documentMockData';
import { toast } from 'react-toastify';
import { api, cn } from '@/externals/utils/fe';

interface DocumentExplorerShellProps {
  initialView?: 'files' | 'master-templates';
}

export default function DocumentExplorerShell({
  initialView = 'files',
}: DocumentExplorerShellProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Primary navigation view mode ('files' or 'master-templates')
  const [activeView, setActiveView] = useState<'files' | 'master-templates'>(() => {
    if (pathname.includes('master-templates') || initialView === 'master-templates') {
      return 'master-templates';
    }
    return 'files';
  });

  // Backend-driven state for directories, files, storage, and pagination
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, page: 1, per_page: 50, last_page: 1 });
  const [isLoadingFiles, setIsLoadingFiles] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [masterTemplates, setMasterTemplates] = useState<MasterDocumentTemplate[]>(() =>
    getMasterTemplates()
  );

  // Active folder / special filter
  const [activeFolderId, setActiveFolderId] = useState<string | null>(() => {
    return searchParams.get('folder') || null;
  });

  // Sync state on URL pathname and search parameters change
  useEffect(() => {
    setMasterTemplates(getMasterTemplates());
    if (pathname.includes('master-templates')) {
      setActiveView('master-templates');
    } else {
      setActiveView('files');
      setActiveFolderId(searchParams.get('folder') || null);
      setPage(1);
    }
  }, [pathname, searchParams]);

  // File explorer UI states
  const [fileViewMode, setFileViewMode] = useState<ViewMode>('grid');
  const [fileSearchQuery, setFileSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [previewingFile, setPreviewingFile] = useState<FileItem | null>(null);
  const [previewInitialPage, setPreviewInitialPage] = useState<number | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showNewFolderModal, setShowNewFolderModal] = useState(false);

  // Master templates UI states
  const [templateSearchQuery, setTemplateSearchQuery] = useState('');
  const [exportingTemplate, setExportingTemplate] = useState<MasterDocumentTemplate | null>(null);
  const [showExportDrawer, setShowExportDrawer] = useState(false);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(fileSearchQuery.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [fileSearchQuery]);

  // Fetch folder tree & storage stats from backend
  const fetchFolders = useCallback(async () => {
    try {
      const res = await api({ url: '/document/api/folders' });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json?.data)) {
        setFolders(json.data);
      }
      if (json?.storage) {
        setStorageStats(json.storage);
      }
    } catch {
      // handled alongside documents fetch
    }
  }, []);

  // Fetch documents from backend with folder, search, status, and pagination
  const fetchDocuments = useCallback(
    async (silent = false) => {
      if (!silent) {
        setIsLoadingFiles(true);
        setLoadError(null);
      }
      try {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('per_page', '50');
        if (activeFolderId === 'trash') {
          params.set('trashed', 'true');
        } else if (activeFolderId) {
          params.set('folder_id', activeFolderId);
        }
        if (debouncedSearch) {
          params.set('search', debouncedSearch);
        }
        if (statusFilter && activeFolderId !== 'trash') {
          params.set('processing_status', statusFilter);
        }

        const res = await api({ url: `/document/api/documents?${params.toString()}` });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(json?.message || `Gagal memuat dokumen (${res.status})`);
        }

        const items = Array.isArray(json?.data)
          ? json.data.map(mapApiDocToFileItem)
          : [];
        setFiles(items);
        if (json?.paginate) {
          setPagination(json.paginate);
        }
        // Keep previewing file fresh if open
        setPreviewingFile((curr) => {
          if (!curr) return null;
          return items.find((it: FileItem) => it.id === curr.id) ?? curr;
        });
      } catch (err) {
        if (!silent) {
          setLoadError(
            err instanceof Error ? err.message : 'Gagal memuat daftar dokumen.'
          );
        }
      } finally {
        if (!silent) {
          setIsLoadingFiles(false);
        }
      }
    },
    [activeFolderId, debouncedSearch, page, statusFilter]
  );

  useEffect(() => {
    if (activeView !== 'files') return;
    void fetchFolders();
    void fetchDocuments(false);
  }, [activeView, fetchFolders, fetchDocuments]);

  // Poll automatically while any file is pending/processing
  const hasInFlightProcessing = useMemo(
    () =>
      files.some(
        (f) => f.processingStatus === 'pending' || f.processingStatus === 'processing'
      ),
    [files]
  );

  useEffect(() => {
    if (!hasInFlightProcessing || activeView !== 'files') return;
    const interval = window.setInterval(() => {
      void fetchDocuments(true);
      void fetchFolders();
    }, 3000);
    return () => window.clearInterval(interval);
  }, [hasInFlightProcessing, activeView, fetchDocuments, fetchFolders]);

  // Navigation history tracking for Finder-style Back & Forward
  const [navHistory, setNavHistory] = useState<string[]>(() => {
    if (pathname.includes('master-templates')) return ['home', 'master-templates'];
    const folder = searchParams.get('folder');
    return folder ? ['home', `folder:${folder}`] : ['home'];
  });
  const [historyIndex, setHistoryIndex] = useState<number>(() => {
    if (pathname.includes('master-templates')) return 1;
    const folder = searchParams.get('folder');
    return folder ? 1 : 0;
  });

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < navHistory.length - 1;

  const navigateToLocation = (loc: string, pushHistory = true) => {
    if (loc === 'home') {
      setActiveView('files');
      setActiveFolderId(null);
      router.push('/document');
    } else if (loc === 'master-templates') {
      setActiveView('master-templates');
      router.push('/document/master-templates');
    } else if (loc.startsWith('folder:')) {
      const folderId = loc.replace('folder:', '');
      setActiveView('files');
      setActiveFolderId(folderId);
      router.push(`/document?folder=${folderId}`);
    }

    if (pushHistory) {
      setNavHistory((prev) => {
        if (prev[historyIndex] === loc) return prev;
        const newHist = prev.slice(0, historyIndex + 1);
        newHist.push(loc);
        return newHist;
      });
      setHistoryIndex((prev) => (navHistory[prev] === loc ? prev : prev + 1));
    }
  };

  const handleSelectFolder = (folderId: string | null) => {
    const loc = folderId ? `folder:${folderId}` : 'home';
    navigateToLocation(loc, true);
  };

  const handleSelectMasterTemplates = () => {
    navigateToLocation('master-templates', true);
  };

  const handleGoBack = () => {
    if (historyIndex > 0) {
      const nextIdx = historyIndex - 1;
      const targetLoc = navHistory[nextIdx];
      setHistoryIndex(nextIdx);
      navigateToLocation(targetLoc, false);
    }
  };

  const handleGoForward = () => {
    if (historyIndex < navHistory.length - 1) {
      const nextIdx = historyIndex + 1;
      const targetLoc = navHistory[nextIdx];
      setHistoryIndex(nextIdx);
      navigateToLocation(targetLoc, false);
    }
  };

  // Find active folder node by UUID or slug
  const findFolderRecursive = (nodes: FolderNode[], id: string): FolderNode | null => {
    for (const node of nodes) {
      if (node.id === id || node.slug === id) return node;
      if (node.children) {
        const found = findFolderRecursive(node.children, id);
        if (found) return found;
      }
    }
    return null;
  };

  const currentFolderNode = useMemo(() => {
    if (!activeFolderId || activeFolderId === 'trash') {
      return null;
    }
    return findFolderRecursive(folders, activeFolderId);
  }, [folders, activeFolderId]);

  // Subfolders of active folder (hidden during search or trash)
  const currentSubFolders = useMemo(() => {
    if (activeFolderId === 'trash' || debouncedSearch) return [];
    if (!activeFolderId) {
      return folders[0]?.children || [];
    }
    if (currentFolderNode?.children) {
      return currentFolderNode.children;
    }
    return [];
  }, [folders, activeFolderId, currentFolderNode, debouncedSearch]);

  // Filtered master templates
  const filteredTemplates = useMemo(() => {
    return masterTemplates.filter((t) => {
      if (templateSearchQuery) {
        const q = templateSearchQuery.toLowerCase();
        return (
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [masterTemplates, templateSearchQuery]);

  const handleDeleteFile = (fileId: string) => {
    setDeletingFileId(fileId);
  };

  const confirmDeleteFile = async () => {
    if (!deletingFileId) return;
    const isPermanent = activeFolderId === 'trash';
    try {
      const url = `/document/api/documents/${deletingFileId}${isPermanent ? '?permanent=true' : ''}`;
      const res = await api({ url, method: 'DELETE' });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(json?.message || 'Gagal menghapus berkas.');
      }
      toast.success(
        json?.message ||
          (isPermanent
            ? 'Berkas dihapus secara permanen.'
            : 'Berkas dipindahkan ke Tempat Sampah.')
      );
      setFiles((prev) => prev.filter((f) => f.id !== deletingFileId));
      void fetchFolders();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus berkas.');
    } finally {
      setDeletingFileId(null);
    }
  };

  const handleRestoreFile = async (fileId: string) => {
    try {
      const res = await api({
        url: `/document/api/documents/${fileId}/restore`,
        method: 'POST',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message || 'Gagal memulihkan berkas.');
      toast.success(json?.message || 'Berkas berhasil dipulihkan.');
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
      void fetchFolders();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memulihkan berkas.');
    }
  };

  const handleRetryProcessing = async (fileId: string) => {
    try {
      const res = await api({
        url: `/document/api/documents/${fileId}/retry`,
        method: 'POST',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message || 'Gagal memproses ulang dokumen.');
      toast.info(json?.message || 'Dokumen dijadwalkan untuk diproses ulang.');
      void fetchDocuments(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menjadwalkan ulang proses.');
    }
  };

  const handleDownloadFile = (file: FileItem) => {
    const targetUrl = file.downloadUrl || `/document/api/documents/${file.id}/download`;
    const a = document.createElement('a');
    a.href = targetUrl;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast.success(`Mengunduh ${file.name}...`);
  };

  const handleOpenSourceCitation = async (source: DocumentChatSource) => {
    const existing = files.find((f) => f.id === source.document_id);
    if (existing) {
      setPreviewInitialPage(source.page_number);
      setPreviewingFile(existing);
      return;
    }
    try {
      const res = await api({ url: `/document/api/documents/${source.document_id}` });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.data) {
        setPreviewInitialPage(source.page_number);
        setPreviewingFile(mapApiDocToFileItem(json.data));
        return;
      }
    } catch {
      // fallback minimal preview object
    }
    setPreviewInitialPage(source.page_number);
    setPreviewingFile({
      id: source.document_id,
      name: source.original_filename,
      extension: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 0,
      sizeFormatted: '-',
      folderId: null,
      category: 'document',
      tags: [],
      uploadedBy: '-',
      updatedAt: '-',
      previewUrl: source.preview_url,
      downloadUrl: source.download_url,
      processingStatus: 'completed',
    });
  };

  // Master Template Actions
  const handleCreateNewTemplate = () => {
    router.push('/document/master-templates/editor');
  };

  const handleEditTemplate = (tpl: MasterDocumentTemplate) => {
    router.push(`/document/master-templates/editor?id=${tpl.id}`);
  };

  const handleDeleteTemplate = (id: string) => {
    setDeletingTemplateId(id);
  };

  const confirmDeleteTemplate = () => {
    if (!deletingTemplateId) return;
    deleteMasterTemplateFromStorage(deletingTemplateId);
    setMasterTemplates((prev) => prev.filter((t) => t.id !== deletingTemplateId));
    toast.success('Master Dokumen berhasil dihapus.');
    setDeletingTemplateId(null);
  };

  const handleUseTemplate = (tpl: MasterDocumentTemplate) => {
    setExportingTemplate(tpl);
    setShowExportDrawer(true);
  };

  return (
    <div className="w-full h-full flex overflow-hidden">
      {/* LEFT PANEL: macOS Finder Style Sidebar */}
      <FolderTreeSidebar
        folders={folders}
        activeFolderId={activeFolderId}
        onSelectFolder={handleSelectFolder}
        isMasterTemplateActive={activeView === 'master-templates'}
        onSelectMasterTemplates={handleSelectMasterTemplates}
        storage={storageStats}
      />

      {/* RIGHT PANEL: Dynamic Main Workspace */}
      <main className="flex-1 flex flex-col h-full overflow-hidden bg-white">
        {activeView === 'files' ? (
          /* ================= MODE A: FILE EXPLORER ================= */
          <>
            <FileExplorerToolbar
              currentFolder={currentFolderNode}
              specialView={activeFolderId === 'trash' ? activeFolderId : null}
              searchQuery={fileSearchQuery}
              onSearchChange={setFileSearchQuery}
              viewMode={fileViewMode}
              onViewModeChange={setFileViewMode}
              canGoBack={canGoBack}
              canGoForward={canGoForward}
              onGoBack={handleGoBack}
              onGoForward={handleGoForward}
              onUploadClick={() => setShowUploadModal(true)}
              onNewFolderClick={() => setShowNewFolderModal(true)}
              statusFilter={statusFilter}
              onStatusFilterChange={(val) => {
                setStatusFilter(val);
                setPage(1);
              }}
            />

            <div className="flex-1 overflow-hidden bg-slate-50/50 flex flex-col">
              {loadError ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                  <WarningCircleIcon size={36} className="text-rose-500 mb-2" weight="duotone" />
                  <h4 className="text-sm font-bold text-slate-700">Gagal Memuat Dokumen</h4>
                  <p className="text-xs text-slate-500 max-w-sm mt-1">{loadError}</p>
                  <button
                    type="button"
                    onClick={() => void fetchDocuments(false)}
                    className="btn mt-4 text-xs h-8 px-4 flex items-center gap-1.5"
                  >
                    <ArrowClockwiseIcon size={14} weight="bold" />
                    <span>Coba Lagi</span>
                  </button>
                </div>
              ) : isLoadingFiles ? (
                <div className="flex-1 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <CircleNotchIcon size={28} className="animate-spin text-primary" />
                  <span className="text-xs font-medium">Memuat berkas dokumen...</span>
                </div>
              ) : (
                <div className="flex-1 overflow-hidden">
                  {fileViewMode === 'grid' ? (
                    <FileGridView
                      files={files}
                      subFolders={currentSubFolders}
                      onFolderClick={handleSelectFolder}
                      onPreviewFile={(f) => {
                        setPreviewInitialPage(null);
                        setPreviewingFile(f);
                      }}
                      onDownloadFile={handleDownloadFile}
                      onDeleteFile={handleDeleteFile}
                      onRetryFile={handleRetryProcessing}
                      onRestoreFile={handleRestoreFile}
                      isTrashView={activeFolderId === 'trash'}
                    />
                  ) : (
                    <FileListView
                      files={files}
                      onPreviewFile={(f) => {
                        setPreviewInitialPage(null);
                        setPreviewingFile(f);
                      }}
                      onDownloadFile={handleDownloadFile}
                      onDeleteFile={handleDeleteFile}
                      onRetryFile={handleRetryProcessing}
                      onRestoreFile={handleRestoreFile}
                      isTrashView={activeFolderId === 'trash'}
                    />
                  )}
                </div>
              )}

              {/* Pagination Footer (when > 1 page) */}
              {!isLoadingFiles && !loadError && pagination.last_page > 1 && (
                <div className="px-5 py-2.5 border-t border-slate-200/80 bg-white flex items-center justify-between text-xs text-slate-500 shrink-0">
                  <span>
                    Menampilkan halaman {pagination.page} dari {pagination.last_page} ({pagination.total} berkas)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="btn-flat !h-7 px-2.5 text-xs"
                    >
                      Sebelumnya
                    </button>
                    <button
                      type="button"
                      disabled={page >= pagination.last_page}
                      onClick={() => setPage((p) => Math.min(pagination.last_page, p + 1))}
                      className="btn-flat !h-7 px-2.5 text-xs"
                    >
                      Berikutnya
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          /* ================= MODE B: MASTER DOKUMEN ================= */
          <>
            <header className="h-14 px-4 border-b border-slate-200/90 bg-white/90 backdrop-blur-md flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex items-center gap-1 shrink-0 mr-1">
                  <button
                    type="button"
                    onClick={handleGoBack}
                    disabled={!canGoBack}
                    title={canGoBack ? 'Kembali (Back)' : undefined}
                    className={cn(
                      'w-7 h-7 rounded-lg flex items-center justify-center transition-colors !bg-transparent',
                      canGoBack
                        ? 'text-slate-600 hover:text-slate-900 hover:!bg-slate-100 active:!bg-slate-200 cursor-pointer'
                        : 'text-slate-400 opacity-25 cursor-default pointer-events-none'
                    )}
                  >
                    <CaretLeftIcon size={16} weight="bold" />
                  </button>
                  <button
                    type="button"
                    onClick={handleGoForward}
                    disabled={!canGoForward}
                    title={canGoForward ? 'Maju (Next)' : undefined}
                    className={cn(
                      'w-7 h-7 rounded-lg flex items-center justify-center transition-colors !bg-transparent',
                      canGoForward
                        ? 'text-slate-600 hover:text-slate-900 hover:!bg-slate-100 active:!bg-slate-200 cursor-pointer'
                        : 'text-slate-400 opacity-25 cursor-default pointer-events-none'
                    )}
                  >
                    <CaretRightIcon size={16} weight="bold" />
                  </button>
                </div>

                <span className="truncate text-slate-800 font-bold text-sm tracking-tight">
                  Master Dokumen
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="relative w-52 sm:w-64 h-8">
                  <MagnifyingGlassIcon
                    size={14}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  />
                  <input
                    type="text"
                    placeholder="Cari master template..."
                    value={templateSearchQuery}
                    onChange={(e) => setTemplateSearchQuery(e.target.value)}
                    className="w-full h-8 pl-8 pr-3 bg-slate-100 text-xs border border-transparent focus:border-primary/40 rounded-lg outline-hidden text-slate-700 leading-none"
                  />
                </div>

                <Link
                  href="/document/master-templates/editor"
                  className="btn !h-8 h-8 text-xs px-3.5 flex items-center gap-1.5 shadow-xs"
                >
                  <PlusIcon size={15} weight="bold" />
                  <span>Tambah Master</span>
                </Link>
              </div>
            </header>

            <div className="flex-1 overflow-hidden bg-slate-50/50">
              <MasterTemplateGrid
                templates={filteredTemplates}
                onUseTemplate={handleUseTemplate}
                onEditTemplate={handleEditTemplate}
                onDeleteTemplate={handleDeleteTemplate}
                onCreateNewClick={handleCreateNewTemplate}
              />
            </div>
          </>
        )}
      </main>

      {/* FLOATING LOCAL AI DOCUMENT CHATBOT */}
      {activeView === 'files' && (
        <DocumentAiAssistant
          activeFolderId={activeFolderId}
          onOpenSourceDocument={(src) => void handleOpenSourceCitation(src)}
        />
      )}

      {/* MODALS & DRAWERS */}
      <UploadFileModal
        show={showUploadModal}
        onClose={() => setShowUploadModal(false)}
        folders={folders}
        currentFolderId={activeFolderId}
        onUploadSuccess={(newFile) => {
          toast.success(`${newFile.name} berhasil diunggah & mulai diproses AI lokal.`);
          void fetchDocuments(true);
          void fetchFolders();
        }}
      />

      <NewFolderModal
        show={showNewFolderModal}
        onClose={() => setShowNewFolderModal(false)}
        currentFolderId={activeFolderId}
        onCreateFolder={() => {
          toast.success('Folder baru berhasil dibuat.');
          void fetchFolders();
        }}
      />

      <FilePreviewModal
        show={Boolean(previewingFile)}
        onClose={() => {
          setPreviewingFile(null);
          setPreviewInitialPage(null);
        }}
        file={previewingFile}
        initialPage={previewInitialPage}
        onDownload={handleDownloadFile}
        onRetry={(id) => void handleRetryProcessing(id)}
      />

      {Boolean(showExportDrawer && exportingTemplate) && (
        <DocumentPrintPreviewModal
          show={showExportDrawer}
          onClose={() => {
            setShowExportDrawer(false);
            setExportingTemplate(null);
          }}
          template={exportingTemplate}
        />
      )}

      {/* Delete File Confirm */}
      <Confirm
        show={Boolean(deletingFileId)}
        toHide={() => setDeletingFileId(null)}
        question={
          activeFolderId === 'trash'
            ? 'Apakah Anda yakin ingin menghapus berkas ini secara permanen beserta file fisiknya?'
            : 'Apakah Anda yakin ingin memindahkan berkas ini ke Tempat Sampah?'
        }
        onApproved={() => void confirmDeleteFile()}
      />

      {/* Delete Master Template Confirm */}
      <Confirm
        show={Boolean(deletingTemplateId)}
        toHide={() => setDeletingTemplateId(null)}
        question="Apakah Anda yakin ingin menghapus konfigurasi Master Dokumen ini?"
        onApproved={confirmDeleteTemplate}
      />
    </div>
  );
}
