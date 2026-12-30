'use client';

import { useCallback, useRef, useState } from 'react';
import {
  FilePdfIcon,
  DownloadSimpleIcon,
  EyeIcon,
  ArrowClockwiseIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import {
  FloatingAiChat,
  type FloatingAiMessage,
} from '@/internals/components/FloatingAiChat';
import { api } from '@/externals/utils/fe';
import type { DocumentChatSource } from '../_components/types';

interface DocumentChatMessageMeta {
  sources?: DocumentChatSource[];
  noRelevantDocuments?: boolean;
  error?: string;
  retryQuery?: string;
  tookMs?: number;
}

interface DocumentAiAssistantProps {
  activeFolderId: string | null;
  onOpenSourceDocument: (source: DocumentChatSource) => void;
}

export default function DocumentAiAssistant({
  activeFolderId,
  onOpenSourceDocument,
}: DocumentAiAssistantProps) {
  const [messages, setMessages] = useState<
    FloatingAiMessage<DocumentChatMessageMeta>[]
  >([]);
  const [isBusy, setIsBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const sendQuery = useCallback(
    async (queryText: string) => {
      const trimmed = queryText.trim();
      if (!trimmed || isBusy) return;

      const userMsg: FloatingAiMessage<DocumentChatMessageMeta> = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: trimmed,
        createdAt: new Date().toISOString(),
      };

      const historyPayload = messages
        .filter((m) => !m.meta?.error && m.text.trim())
        .slice(-4)
        .map((m) => ({ role: m.role, content: m.text }));

      setMessages((prev) => [...prev, userMsg]);
      setIsBusy(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await api({
          url: '/document/api/chat',
          method: 'POST',
          body: {
            query: trimmed,
            history: historyPayload,
            ...(activeFolderId && activeFolderId !== 'trash'
              ? { filters: { folder_id: activeFolderId } }
              : {}),
          },
          signal: controller.signal,
        });

        const payload = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(
            payload?.message ||
              payload?.error ||
              `Gagal menghubungi asisten dokumen lokal (${res.status}).`
          );
        }

        const assistantMsg: FloatingAiMessage<DocumentChatMessageMeta> = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: String(payload?.answer || 'Tidak ada jawaban.'),
          createdAt: new Date().toISOString(),
          meta: {
            sources: Array.isArray(payload?.sources) ? payload.sources : [],
            noRelevantDocuments: Boolean(payload?.no_relevant_documents),
            tookMs: typeof payload?.took_ms === 'number' ? payload.took_ms : undefined,
          },
        };

        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        if ((err as any)?.name === 'AbortError') return;
        const errText =
          err instanceof Error
            ? err.message
            : 'Terjadi kesalahan saat mencari dokumen.';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: `Gagal memproses pertanyaan: ${errText}`,
            createdAt: new Date().toISOString(),
            meta: {
              error: errText,
              retryQuery: trimmed,
            },
          },
        ]);
      } finally {
        setIsBusy(false);
        abortRef.current = null;
      }
    },
    [activeFolderId, isBusy, messages]
  );

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    setIsBusy(false);
  }, []);

  return (
    <FloatingAiChat<DocumentChatMessageMeta>
      messages={messages}
      isBusy={isBusy}
      onStop={handleStop}
      onSubmit={async ({ prompt }) => {
        await sendQuery(prompt);
      }}
      title="Asisten Dokumen AI (Lokal)"
      triggerTitle="Tanya Dokumen AI"
      triggerSubtitle="Cari isi PDF & OCR dengan Qwen lokal"
      greetingTitle="Cari isi dokumen dengan bahasa natural"
      greetingSubtitle='Contoh: "Carikan laporan kegiatan OSIS tahun 2025 tentang MPLS"'
      placeholder="Tanyakan isi dokumen PDF..."
      enableAttachments={false}
      enableVoice={false}
      renderMessageExtra={(msg) => {
        if (msg.role !== 'assistant') return null;

        if (msg.meta?.error && msg.meta.retryQuery) {
          return (
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
              <WarningCircleIcon size={15} className="shrink-0" weight="bold" />
              <span className="flex-1 truncate">{msg.meta.error}</span>
              <button
                type="button"
                onClick={() => void sendQuery(msg.meta!.retryQuery!)}
                className="btn-flat !h-6 px-2 text-[10px] inline-flex items-center gap-1"
              >
                <ArrowClockwiseIcon size={12} weight="bold" />
                <span>Coba Lagi</span>
              </button>
            </div>
          );
        }

        const sources = msg.meta?.sources ?? [];
        if (sources.length === 0) return null;

        return (
          <div className="mt-2.5 space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Sumber Dokumen ({sources.length})
            </div>
            <div className="space-y-1.5">
              {sources.map((src) => (
                <div
                  key={`${src.document_id}-${src.page_number}-${src.source_number}`}
                  className="rounded-lg border border-slate-200/90 bg-slate-50/80 p-2.5 text-[11px] space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FilePdfIcon
                        size={15}
                        weight="duotone"
                        className="text-rose-500 shrink-0"
                      />
                      <span
                        className="font-bold text-slate-800 truncate"
                        title={src.original_filename}
                      >
                        {src.original_filename}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="rounded bg-primary/10 text-primary font-semibold px-1.5 py-0.5 text-[10px]">
                        Hal. {src.page_number}
                      </span>
                      <span className="rounded bg-slate-200/70 text-slate-600 font-mono px-1.5 py-0.5 text-[10px]">
                        {Math.round(src.score * 100)}%
                      </span>
                    </div>
                  </div>

                  {src.section_heading && (
                    <div className="text-[10px] font-semibold text-slate-500 truncate">
                      Bagian: {src.section_heading}
                    </div>
                  )}

                  <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-3">
                    “{src.excerpt}”
                  </p>

                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onOpenSourceDocument(src)}
                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                    >
                      <EyeIcon size={12} weight="bold" />
                      <span>Buka Halaman {src.page_number}</span>
                    </button>
                    <a
                      href={src.download_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 hover:text-emerald-700"
                    >
                      <DownloadSimpleIcon size={12} weight="bold" />
                      <span>Unduh PDF</span>
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      }}
    />
  );
}
