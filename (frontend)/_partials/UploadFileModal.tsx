'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  UploadSimpleIcon,
  CloudArrowUpIcon,
  FilePdfIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import Modal from '@/externals/components/popups/Modal';
import { api } from '@/externals/utils/fe';
import general from '@/externals/utils/general';
import {
  DocumentVisibility,
  FileCategory,
  FileItem,
  FolderNode,
} from '../_components/types';

interface UploadFileModalProps {
  show: boolean;
  onClose: () => void;
  folders: FolderNode[];
  currentFolderId: string | null;
  onUploadSuccess: (newFile: FileItem) => void;
}

function flattenFolders(
  nodes: FolderNode[],
  depth = 0
): Array<{ id: string; label: string }> {
  const result: Array<{ id: string; label: string }> = [];
  for (const node of nodes) {
    const indent = depth > 0 ? `${'— '.repeat(depth)}` : '';
    result.push({ id: node.id, label: `${indent}${node.name}` });
    if (node.children?.length) {
      result.push(...flattenFolders(node.children, depth + 1));
    }
  }
  return result;
}

export function mapApiDocToFileItem(raw: any): FileItem {
  return {
    id: String(raw.id),
    name: String(raw.original_filename || raw.name || 'document.pdf'),
    extension: (raw.extension || 'pdf') as FileItem['extension'],
    mimeType: String(raw.mime_type || 'application/pdf'),
    sizeBytes: Number(raw.file_size || 0),
    sizeFormatted:
      raw.size_formatted || general.formatFileSize(Number(raw.file_size || 0)),
    folderId: raw.folder_id ? String(raw.folder_id) : null,
    folderSlug: raw.folder_slug ? String(raw.folder_slug) : null,
    category: (raw.category || 'document') as FileCategory,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    uploadedBy: String(raw.uploaded_by || 'Pengguna'),
    updatedAt: String(raw.updated_at_formatted || raw.updated_at || ''),
    previewUrl: raw.preview_url || `/document/api/documents/${raw.id}/download?inline=1`,
    downloadUrl: raw.download_url || `/document/api/documents/${raw.id}/download`,
    checksum: raw.checksum || undefined,
    pageCount: raw.page_count ?? null,
    documentYear: raw.document_year ?? null,
    visibility: (raw.visibility || 'tenant') as DocumentVisibility,
    processingStatus: raw.processing_status || 'pending',
    processingError: raw.processing_error ?? null,
    deletedAt: raw.deleted_at ?? null,
    metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
  };
}

export default function UploadFileModal({
  show,
  onClose,
  folders,
  currentFolderId,
  onUploadSuccess,
}: UploadFileModalProps) {
  const flatFolders = useMemo(() => flattenFolders(folders), [folders]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [targetFolder, setTargetFolder] = useState('');
  const [fileName, setFileName] = useState('');
  const [category, setCategory] = useState<FileCategory>('document');
  const [documentYear, setDocumentYear] = useState('');
  const [visibility, setVisibility] = useState<DocumentVisibility>('tenant');
  const [tags, setTags] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!show) return;
    setErrorMsg(null);
    if (currentFolderId && currentFolderId !== 'trash') {
      setTargetFolder(currentFolderId);
    } else if (flatFolders.length > 0 && !targetFolder) {
      setTargetFolder(flatFolders[0].id);
    }
  }, [show, currentFolderId, flatFolders]);

  if (!show) return null;

  const handlePickFile = (file: File | null) => {
    setErrorMsg(null);
    if (!file) return;
    const isPdf =
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setErrorMsg('Hanya file PDF (.pdf) yang didukung pada tahap ini.');
      return;
    }
    setSelectedFile(file);
    if (!fileName.trim()) {
      setFileName(file.name);
    }
    const yearMatch = file.name.match(/\b(20[0-4]\d)\b/);
    if (yearMatch && !documentYear) {
      setDocumentYear(yearMatch[1]);
    }
  };

  const resetForm = () => {
    setSelectedFile(null);
    setFileName('');
    setTags('');
    setDocumentYear('');
    setCategory('document');
    setVisibility('tenant');
    setErrorMsg(null);
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      setErrorMsg('Silakan pilih berkas PDF terlebih dahulu.');
      return;
    }

    setIsUploading(true);
    setErrorMsg(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      if (fileName.trim()) formData.append('original_filename', fileName.trim());
      if (targetFolder) formData.append('folder_id', targetFolder);
      formData.append('category', category);
      formData.append('visibility', visibility);
      if (tags.trim()) formData.append('tags', tags.trim());
      if (documentYear.trim()) formData.append('document_year', documentYear.trim());

      const res = await api({
        url: '/document/api/documents/upload',
        method: 'POST',
        body: formData,
      });

      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          payload?.message || payload?.error || `Gagal mengunggah dokumen (${res.status}).`
        );
      }

      const mapped = mapApiDocToFileItem(payload.data);
      resetForm();
      onUploadSuccess(mapped);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengunggah dokumen.');
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Modal
      show={show}
      toHide={() => {
        if (!isUploading) {
          resetForm();
          onClose();
        }
      }}
      className="max-w-lg"
      title={
        <div className="flex items-center gap-2">
          <UploadSimpleIcon className="text-primary text-xl" />
          <span className="text-sm font-bold text-slate-800">Unggah Dokumen PDF</span>
        </div>
      }
    >
      <div className="p-4 space-y-4">
        {/* Drop Zone */}
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => handlePickFile(e.target.files?.[0] ?? null)}
        />
        <div
          onClick={() => !isUploading && fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handlePickFile(e.dataTransfer.files?.[0] ?? null);
          }}
          className={`border-2 border-dashed rounded-xl p-5 text-center transition-all cursor-pointer ${
            isDragging
              ? 'border-primary bg-primary/10'
              : selectedFile
                ? 'border-emerald-300 bg-emerald-50/40'
                : 'border-slate-200 hover:border-primary/60 bg-slate-50/60 hover:bg-primary/5'
          }`}
        >
          {selectedFile ? (
            <div className="flex items-center justify-between gap-3 text-left">
              <div className="flex items-center gap-2.5 min-w-0">
                <FilePdfIcon size={32} weight="duotone" className="text-rose-500 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-800 truncate">{selectedFile.name}</p>
                  <p className="text-[10px] text-slate-500">
                    {general.formatFileSize(selectedFile.size)} • Siap diunggah & diproses OCR/AI lokal
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFile(null);
                  setFileName('');
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="p-1 rounded-lg hover:bg-slate-200/70 text-slate-500"
                title="Hapus pilihan file"
              >
                <XIcon size={14} weight="bold" />
              </button>
            </div>
          ) : (
            <>
              <CloudArrowUpIcon size={40} className="mx-auto text-slate-400 mb-2" weight="duotone" />
              <p className="text-xs font-semibold text-slate-700">
                Tarik & lepaskan berkas PDF ke sini, atau{' '}
                <span className="text-primary underline">telusuri file</span>
              </p>
              <p className="text-[10px] text-slate-400 mt-1">
                Mendukung dokumen PDF digital & hasil scan (OCR lokal otomatis) hingga 50 MB
              </p>
            </>
          )}
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
            <WarningCircleIcon size={16} className="shrink-0 mt-0.5" weight="bold" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Form Fields */}
        <div className="space-y-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              Nama Tampilan Berkas
            </label>
            <input
              type="text"
              placeholder="Contoh: LPJ_Panitia_MPLS_2025.pdf"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              disabled={isUploading}
              className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Direktori Tujuan
              </label>
              <select
                value={targetFolder}
                onChange={(e) => setTargetFolder(e.target.value)}
                disabled={isUploading}
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
              >
                <option value="">Tanpa Folder Khusus</option>
                {flatFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Kategori Dokumen
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as FileCategory)}
                disabled={isUploading}
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
              >
                <option value="document">Dokumen Umum</option>
                <option value="curriculum">Kurikulum</option>
                <option value="administration">Administrasi & SK</option>
                <option value="certificate">Sertifikat / Piagam</option>
                <option value="archive">Arsip & Laporan</option>
                <option value="general">Lainnya</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Tahun Dokumen
              </label>
              <input
                type="number"
                min={2000}
                max={2099}
                placeholder="2025"
                value={documentYear}
                onChange={(e) => setDocumentYear(e.target.value)}
                disabled={isUploading}
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Hak Akses
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as DocumentVisibility)}
                disabled={isUploading}
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
              >
                <option value="tenant">Semua Pengguna Sekolah</option>
                <option value="role">Berdasarkan Role</option>
                <option value="private">Pribadi (Pemilik & Admin)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Tag (Koma)
              </label>
              <input
                type="text"
                placeholder="OSIS, MPLS"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                disabled={isUploading}
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
              />
            </div>
          </div>
        </div>

        {/* Modal Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={() => {
              resetForm();
              onClose();
            }}
            disabled={isUploading}
            className="btn-flat text-xs py-1.5 px-3.5"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={() => void handleUpload()}
            disabled={isUploading || !selectedFile}
            className="btn text-xs py-1.5 px-4 flex items-center gap-1.5"
          >
            {isUploading ? (
              <span>Mengunggah...</span>
            ) : (
              <>
                <CloudArrowUpIcon size={16} weight="bold" />
                <span>Mulai Unggah</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
