'use client';

import { useState } from 'react';
import { FolderSimplePlusIcon, PaletteIcon, WarningCircleIcon } from '@phosphor-icons/react';
import Modal from '@/externals/components/popups/Modal';
import { api } from '@/externals/utils/fe';
import { FolderNode } from '../_components/types';

interface NewFolderModalProps {
  show: boolean;
  onClose: () => void;
  currentFolderId: string | null;
  onCreateFolder: (newFolder: FolderNode) => void;
}

export default function NewFolderModal({
  show,
  onClose,
  currentFolderId,
  onCreateFolder,
}: NewFolderModalProps) {
  const [folderName, setFolderName] = useState('');
  const [color, setColor] = useState('#0284c7');
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const presetColors = [
    '#0284c7',
    '#4f46e5',
    '#059669',
    '#d97706',
    '#e11d48',
    '#7c3aed',
    '#0891b2',
  ];

  if (!show) return null;

  const handleCreate = async () => {
    if (!folderName.trim()) return;
    setIsSaving(true);
    setErrorMsg(null);

    try {
      const res = await api({
        url: '/document/api/folders',
        method: 'POST',
        body: {
          name: folderName.trim(),
          parent_id: currentFolderId && currentFolderId !== 'trash' ? currentFolderId : undefined,
          color,
        },
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(payload?.message || 'Gagal membuat folder.');
      }
      onCreateFolder(payload.data);
      setFolderName('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal membuat folder.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal
      show={show}
      toHide={() => !isSaving && onClose()}
      className="max-w-md"
      title={
        <div className="flex items-center gap-2">
          <FolderSimplePlusIcon className="text-primary text-xl" />
          <span className="text-sm font-bold text-slate-800">Buat Folder Baru</span>
        </div>
      }
    >
      <div className="p-4 space-y-4">
        {errorMsg && (
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
            <WarningCircleIcon size={15} className="shrink-0 mt-0.5" weight="bold" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-1">
            Nama Folder
          </label>
          <input
            type="text"
            placeholder="Contoh: Laporan Kegiatan OSIS"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            disabled={isSaving}
            className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg outline-hidden focus:border-primary transition-all bg-white"
            autoFocus
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-2 flex items-center gap-1.5">
            <PaletteIcon size={14} />
            <span>Warna Aksen Folder</span>
          </label>
          <div className="flex items-center gap-2">
            {presetColors.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                style={{ backgroundColor: c }}
                className={`w-6 h-6 rounded-full transition-transform ${
                  color === c ? 'scale-125 ring-2 ring-offset-2 ring-primary' : 'hover:scale-110'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="btn-flat text-xs py-1.5 px-3.5"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={!folderName.trim() || isSaving}
            className="btn text-xs py-1.5 px-4"
          >
            {isSaving ? 'Menyimpan...' : 'Simpan Folder'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
