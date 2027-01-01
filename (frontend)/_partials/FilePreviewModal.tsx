'use client';

import {
  DownloadSimpleIcon,
  FilePdfIcon,
  FileDocIcon,
  FileXlsIcon,
  FileIcon,
  ClockIcon,
  ArrowClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import Modal from '@/externals/components/popups/Modal';
import { FileItem } from '../_components/types';

interface FilePreviewModalProps {
  show: boolean;
  onClose: () => void;
  file: FileItem | null;
  initialPage?: number | null;
  onDownload: (file: FileItem) => void;
  onRetry?: (fileId: string) => void;
}

export default function FilePreviewModal({
  show,
  onClose,
  file,
  initialPage,
  onDownload,
  onRetry,
}: FilePreviewModalProps) {
  if (!show || !file) return null;

  const renderFileIcon = (ext: string) => {
    switch (ext) {
      case 'pdf':
        return <FilePdfIcon size={24} weight="duotone" className="text-rose-500" />;
      case 'docx':
        return <FileDocIcon size={24} weight="duotone" className="text-blue-500" />;
      case 'xlsx':
        return <FileXlsIcon size={24} weight="duotone" className="text-emerald-500" />;
      default:
        return <FileIcon size={24} weight="duotone" className="text-slate-400" />;
    }
  };

  const pdfEmbedUrl = file.previewUrl
    ? initialPage && initialPage > 0
      ? `${file.previewUrl.split('#')[0]}#page=${initialPage}`
      : file.previewUrl
    : null;

  const extractionStats = file.metadata?.extraction;

  return (
    <Modal
      show={show}
      toHide={onClose}
      variant="plain"
      className="max-w-4xl"
      title={
        <div className="flex items-center gap-2 min-w-0">
          {renderFileIcon(file.extension)}
          <span className="text-sm font-bold text-slate-800 truncate max-w-md">
            {file.name}
          </span>
          {initialPage && initialPage > 0 && (
            <span className="text-[10px] font-semibold bg-primary/10 text-primary px-2 py-0.5 rounded-full shrink-0">
              Halaman {initialPage}
            </span>
          )}
        </div>
      }
      rightElement={
        <div className="ml-auto flex items-center gap-2">
          {file.processingStatus === 'failed' && onRetry && (
            <button
              type="button"
              onClick={() => onRetry(file.id)}
              className="btn-flat text-xs py-1.5 px-3 flex items-center gap-1.5 text-amber-700"
            >
              <ArrowClockwiseIcon size={14} weight="bold" />
              <span>Proses Ulang</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="btn text-xs py-1.5 px-3 flex items-center gap-1.5 shadow-xs"
          >
            <DownloadSimpleIcon size={15} weight="bold" />
            <span className="hidden sm:inline">Unduh</span>
            <span>({file.sizeFormatted})</span>
          </button>
        </div>
      }
    >
      <div className="p-4 sm:p-5 space-y-4">
        {/* Processing Status & Metadata Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1 font-semibold">
              {file.processingStatus === 'completed' ? (
                <>
                  <CheckCircleIcon size={14} weight="fill" className="text-emerald-600" />
                  <span className="text-emerald-700">Terindeks AI</span>
                </>
              ) : file.processingStatus === 'failed' ? (
                <>
                  <WarningCircleIcon size={14} weight="fill" className="text-rose-600" />
                  <span className="text-rose-700">Pemrosesan Gagal</span>
                </>
              ) : (
                <>
                  <CircleNotchIcon size={14} className="animate-spin text-amber-600" />
                  <span className="text-amber-700">
                    {file.processingStatus === 'processing'
                      ? 'Sedang Ekstraksi / OCR...'
                      : 'Menunggu Antrean...'}
                  </span>
                </>
              )}
            </span>

            {typeof file.pageCount === 'number' && (
              <span>{file.pageCount} halaman</span>
            )}
            {extractionStats && (
              <span className="text-slate-400">
                Digital: {extractionStats.digital_pages ?? 0} • OCR: {extractionStats.ocr_pages ?? 0} • Chunk: {extractionStats.chunk_count ?? 0}
              </span>
            )}
          </div>

          <div className="font-mono text-[10px] text-slate-400">
            ID Berkas: {file.id}
          </div>
        </div>

        {file.processingStatus === 'failed' && file.processingError && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
            <strong>Log Error:</strong> {file.processingError}
          </div>
        )}

        {/* Document Viewer Frame */}
        <div className="w-full bg-slate-100/80 rounded-xl border border-slate-200/80 overflow-hidden">
          {pdfEmbedUrl && file.extension === 'pdf' ? (
            <iframe
              key={pdfEmbedUrl}
              src={pdfEmbedUrl}
              title={file.name}
              className="w-full h-[60vh] bg-white"
            />
          ) : (
            <div className="p-6 flex flex-col items-center justify-center text-center min-h-[240px]">
              <h4 className="text-xs sm:text-sm font-bold text-slate-800">
                {file.name}
              </h4>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                Pratinjau langsung tersedia untuk berkas PDF. Gunakan tombol Unduh untuk membuka berkas ini.
              </p>
            </div>
          )}
        </div>

        {/* Modal Footer Controls */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <ClockIcon size={13} />
            <span>Terakhir diperbarui: {file.updatedAt}</span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="btn-flat text-xs py-1.5 px-3.5"
          >
            Tutup
          </button>
        </div>
      </div>
    </Modal>
  );
}
