import { getDocumentConfig } from "../config";
import type { ExtractedPage } from "./pdfPipeline";

export interface DocumentChunkDraft {
  pageNumber: number;
  chunkIndex: number;
  sectionHeading: string | null;
  extractionMethod: "pymupdf" | "rapidocr";
  tokenCount: number;
  content: string;
}

export interface ChunkingOptions {
  targetTokens?: number;
  overlapTokens?: number;
  maxTokens?: number;
}

/**
 * Estimates token count cleanly for Indonesian & English text without external tokenizer dependencies.
 * Empirically ~1.3 tokens per whitespace word (or ~4 chars/token for dense text).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const words = trimmed.split(/\s+/).length;
  const byWords = Math.ceil(words * 1.3);
  const byChars = Math.ceil(trimmed.length / 4);
  return Math.max(byWords, Math.round((byWords + byChars) / 2));
}

/**
 * Detects whether a line looks like a document heading/section title (Indonesian & formal documents).
 */
export function detectHeadingLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 120) return null;
  // Ignore lines ending with sentence punctuation (unless it's a colon header)
  if (/[.,;!?]$/.test(trimmed)) return null;

  // Pattern 1: Explicit Indonesian/formal structural headings
  if (
    /^(BAB\s+[IVXLCDM0-9]+|BAGIAN\s+[A-Z0-9]+|PASAL\s+\d+|LAMPIRAN\s+[A-Z0-9]*|KEGIATAN\s+\d*|AGENDA|LAPORAN\s+|SURAT\s+|KEPUTUSAN\s+)/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }

  // Pattern 2: Numbered section headings like "1. Pendahuluan", "2.1 Tujuan Kegiatan", "A. Latar Belakang"
  if (/^([A-Z]\.|[IVXLCDM]+\.|\d+(\.\d+){0,2}\.?)\s+[A-Za-zÀ-ÿ].{2,90}$/.test(trimmed)) {
    // Avoid list sentences with too many words
    if (trimmed.split(/\s+/).length <= 12) {
      return trimmed;
    }
  }

  // Pattern 3: ALL CAPS heading lines (e.g. "LAPORAN PERTANGGUNGJAWABAN KEGIATAN MPLS 2025")
  const letters = trimmed.replace(/[^A-Za-zÀ-ÿ]/g, "");
  if (
    letters.length >= 4 &&
    letters === letters.toUpperCase() &&
    trimmed.split(/\s+/).length <= 14
  ) {
    return trimmed;
  }

  return null;
}

/**
 * Splits a long paragraph into sentence-aligned units without breaking mid-sentence when possible.
 */
function splitIntoSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];

  // Split on sentence boundaries while keeping abbreviations like "No.", "Dr.", "S.Pd." intact
  const rawParts = trimmed
    .replace(/(?<=[.!?])\s+(?=[A-Z0-9"“'(])/g, "\n")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  return rawParts.length > 0 ? rawParts : [trimmed];
}

/**
 * Splits an oversized single sentence by word boundaries as a last resort.
 */
function splitOversizedUnit(text: string, maxTokens: number): string[] {
  const words = text.trim().split(/\s+/);
  const maxWords = Math.max(20, Math.floor(maxTokens / 1.3));
  const parts: string[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    parts.push(words.slice(i, i + maxWords).join(" "));
  }
  return parts;
}

/**
 * Extracts a trailing overlap suffix (~overlapTokens) respecting sentence/word boundaries.
 */
function extractOverlapTail(text: string, overlapTokens: number): string {
  if (overlapTokens <= 0) return "";
  const sentences = splitIntoSentences(text);
  const picked: string[] = [];
  let tokens = 0;

  for (let i = sentences.length - 1; i >= 0; i--) {
    const s = sentences[i];
    const sTokens = estimateTokens(s);
    if (picked.length > 0 && tokens + sTokens > overlapTokens * 1.25) break;
    picked.unshift(s);
    tokens += sTokens;
    if (tokens >= overlapTokens) break;
  }

  const combined = picked.join(" ").trim();
  if (estimateTokens(combined) <= overlapTokens * 1.5) {
    return combined;
  }

  // Fallback: take last N words
  const words = text.trim().split(/\s+/);
  const keepWords = Math.max(10, Math.floor(overlapTokens / 1.3));
  return words.slice(-keepWords).join(" ");
}

/**
 * Chunks extracted PDF pages into semantically coherent chunks while preserving:
 * - page_number
 * - monotonic chunk_index across the document
 * - section_heading context
 * - sentence/paragraph boundaries
 * - configurable target token size (500-800 baseline) & overlap (80-120 baseline)
 */
export function chunkExtractedPages(
  pages: ExtractedPage[],
  options?: ChunkingOptions
): DocumentChunkDraft[] {
  const cfg = getDocumentConfig();
  const targetTokens = options?.targetTokens ?? cfg.chunkTargetTokens;
  const overlapTokens = Math.min(
    options?.overlapTokens ?? cfg.chunkOverlapTokens,
    Math.floor(targetTokens / 2)
  );
  const maxTokens = Math.max(
    options?.maxTokens ?? cfg.chunkMaxTokens,
    targetTokens
  );

  const chunks: DocumentChunkDraft[] = [];
  let currentHeading: string | null = null;
  let globalChunkIndex = 0;

  for (const page of pages) {
    const pageText = (page.text || "").trim();
    if (!pageText) continue;

    // Split page into paragraphs/lines, tracking headings
    const rawParagraphs = pageText
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    interface Segment {
      text: string;
      heading: string | null;
    }

    const segments: Segment[] = [];
    for (const para of rawParagraphs) {
      const lines = para.split("\n").map((l) => l.trim()).filter(Boolean);
      const firstLineHeading = lines.length > 0 ? detectHeadingLine(lines[0]) : null;
      if (firstLineHeading) {
        currentHeading = firstLineHeading;
      }

      const paraTokens = estimateTokens(para);
      if (paraTokens <= maxTokens) {
        segments.push({ text: para, heading: currentHeading });
      } else {
        const sentences = splitIntoSentences(para);
        for (const sent of sentences) {
          if (estimateTokens(sent) <= maxTokens) {
            segments.push({ text: sent, heading: currentHeading });
          } else {
            for (const sub of splitOversizedUnit(sent, maxTokens)) {
              segments.push({ text: sub, heading: currentHeading });
            }
          }
        }
      }
    }

    let bufferParts: string[] = [];
    let bufferTokens = 0;
    let bufferHeading: string | null = currentHeading;

    const flushBuffer = () => {
      const content = bufferParts.join("\n\n").trim();
      if (!content) return;
      chunks.push({
        pageNumber: page.page_number,
        chunkIndex: globalChunkIndex++,
        sectionHeading: bufferHeading,
        extractionMethod: page.extraction_method,
        tokenCount: estimateTokens(content),
        content,
      });
    };

    for (const seg of segments) {
      const segTokens = estimateTokens(seg.text);

      // If starting a fresh buffer, attach segment's heading
      if (bufferParts.length === 0) {
        bufferHeading = seg.heading;
      }

      if (bufferParts.length > 0 && bufferTokens + segTokens > targetTokens) {
        const prevContent = bufferParts.join("\n\n").trim();
        flushBuffer();

        const overlap = extractOverlapTail(prevContent, overlapTokens);
        bufferParts = overlap ? [overlap, seg.text] : [seg.text];
        bufferTokens = estimateTokens(bufferParts.join("\n\n"));
        bufferHeading = seg.heading ?? bufferHeading;
      } else {
        bufferParts.push(seg.text);
        bufferTokens += segTokens;
        if (!bufferHeading && seg.heading) {
          bufferHeading = seg.heading;
        }
      }
    }

    if (bufferParts.length > 0) {
      flushBuffer();
    }
  }

  return chunks;
}
