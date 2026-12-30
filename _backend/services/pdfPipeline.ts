import { spawn } from "node:child_process";
import fs from "node:fs";
import { getDocumentConfig } from "../config";

export interface ExtractedPage {
  page_number: number;
  extraction_method: "pymupdf" | "rapidocr";
  text: string;
  char_count: number;
  meaningful_chars: number;
  ocr_confidence: number | null;
}

export interface PdfExtractionResult {
  ok: boolean;
  page_count: number;
  metadata: {
    title: string | null;
    author: string | null;
    subject: string | null;
    keywords: string | null;
    creator: string | null;
    producer: string | null;
    creation_date: string | null;
  };
  stats: {
    digital_pages: number;
    ocr_pages: number;
    empty_pages: number;
    elapsed_ms: number;
  };
  pages: ExtractedPage[];
  error?: string;
}

function resolvePythonBin(): string {
  const cfg = getDocumentConfig();
  if (fs.existsSync(cfg.pythonBin)) return cfg.pythonBin;
  return "python3";
}

function runPythonProcessor(args: string[], timeoutMs = 300_000): Promise<string> {
  const cfg = getDocumentConfig();
  const pythonBin = resolvePythonBin();

  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, [cfg.pdfProcessorScript, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        // Ensure RapidOCR / ONNX Runtime does not call home
        HF_HUB_OFFLINE: "1",
      },
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Gagal menjalankan Python PDF processor (${pythonBin}): ${err.message}`
        )
      );
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Proses ekstraksi PDF/OCR timeout setelah ${timeoutMs}ms.`));
        return;
      }
      if (code !== 0) {
        // Check if stdout contains structured JSON error
        const trimmedOut = stdout.trim();
        if (trimmedOut.startsWith("{")) {
          try {
            const parsed = JSON.parse(trimmedOut);
            if (parsed?.error) {
              reject(new Error(`PDF processor error: ${parsed.error}`));
              return;
            }
          } catch {
            // ignore
          }
        }
        reject(
          new Error(
            `Python PDF processor gagal (exit ${code}): ${(stderr || stdout).slice(0, 500)}`
          )
        );
        return;
      }
      resolve(stdout);
    });
  });
}

/**
 * Extracts text per page from a PDF using PyMuPDF, falling back to RapidOCR ONLY for scanned/missing-text pages.
 * Original PDF is opened read-only and never modified.
 */
export async function extractPdfPages(
  absolutePdfPath: string
): Promise<PdfExtractionResult> {
  const cfg = getDocumentConfig();
  const args = [
    "--pdf",
    absolutePdfPath,
    "--min-chars",
    String(cfg.ocrMinCharsPerPage),
    "--dpi",
    String(cfg.ocrRenderDpi),
  ];

  if (cfg.ocrModelDir && fs.existsSync(cfg.ocrModelDir)) {
    args.push("--model-dir", cfg.ocrModelDir);
  }

  const rawOut = await runPythonProcessor(args);
  let parsed: PdfExtractionResult;
  try {
    parsed = JSON.parse(rawOut) as PdfExtractionResult;
  } catch (err) {
    throw new Error(
      `Output JSON PDF processor tidak valid: ${rawOut.slice(0, 300)}`
    );
  }

  if (!parsed.ok) {
    throw new Error(parsed.error || "Ekstraksi PDF gagal tanpa pesan detail.");
  }

  return parsed;
}

export async function checkPdfProcessorHealth(): Promise<{
  ok: boolean;
  pythonBin: string;
  details?: any;
  error?: string;
}> {
  const pythonBin = resolvePythonBin();
  try {
    const out = await runPythonProcessor(["--health"], 30_000);
    const parsed = JSON.parse(out);
    return { ok: Boolean(parsed.ok), pythonBin, details: parsed };
  } catch (err) {
    return {
      ok: false,
      pythonBin,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
