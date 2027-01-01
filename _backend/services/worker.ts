import crypto from "node:crypto";
import os from "node:os";
import { getDocumentConfig } from "../config";
import { documentDb } from "../databases/db";
import { chunkExtractedPages } from "./chunker";
import { generateLocalEmbeddings, toPgVectorLiteral } from "./localAiRuntime";
import { extractPdfPages } from "./pdfPipeline";
import { resolveSafeStoragePath } from "./storage";

const WORKER_ID = `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;

interface DocumentJobRow {
  id: string;
  document_id: string;
  job_type: string;
  status: string;
  attempt_count: number;
  max_attempts: number;
}

const globalWorkerState = globalThis as unknown as {
  __documentWorkerActiveCount?: number;
  __documentWorkerPollTimer?: ReturnType<typeof setInterval> | null;
  __documentWorkerDrainScheduled?: boolean;
};

function getActiveCount(): number {
  return globalWorkerState.__documentWorkerActiveCount ?? 0;
}

function setActiveCount(n: number): void {
  globalWorkerState.__documentWorkerActiveCount = n;
}

/**
 * Infers a 4-digit document year (2000-2099) from filename or extracted text if not provided.
 */
function inferDocumentYear(filename: string, sampleText: string): number | null {
  const fromName = filename.match(/\b(20[0-4]\d)\b/);
  if (fromName) return Number.parseInt(fromName[1], 10);
  const fromText = sampleText.slice(0, 2000).match(/\b(20[0-4]\d)\b/);
  if (fromText) return Number.parseInt(fromText[1], 10);
  return null;
}

/**
 * Releases stale running locks if a previous process crashed mid-job.
 */
export async function recoverStaleLocks(): Promise<number> {
  const cfg = getDocumentConfig();
  const cutoff = new Date(Date.now() - cfg.workerStaleLockMs);

  const recovered = await documentDb("document_jobs")
    .where("status", "running")
    .where("locked_at", "<", cutoff)
    .update({
      status: "queued",
      locked_by: null,
      locked_at: null,
      updated_at: documentDb.fn.now(),
    });

  return Number(recovered || 0);
}

/**
 * Atomically claims the next queued job using PostgreSQL `FOR UPDATE SKIP LOCKED`.
 * Prevents double processing even with multiple worker instances.
 */
async function claimNextJob(): Promise<DocumentJobRow | null> {
  return await documentDb.transaction(async (trx) => {
    const claimed = await trx.raw(
      `
      SELECT id, document_id, job_type, status, attempt_count, max_attempts
      FROM document_jobs
      WHERE status = 'queued'
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
      `
    );

    const job = claimed.rows?.[0] as DocumentJobRow | undefined;
    if (!job) return null;

    await trx("document_jobs")
      .where("id", job.id)
      .update({
        status: "running",
        attempt_count: job.attempt_count + 1,
        locked_by: WORKER_ID,
        locked_at: trx.fn.now(),
        started_at: trx.fn.now(),
        error_message: null,
        updated_at: trx.fn.now(),
      });

    await trx("documents")
      .where("id", job.document_id)
      .update({
        processing_status: "processing",
        processing_error: null,
        updated_at: trx.fn.now(),
      });

    return { ...job, attempt_count: job.attempt_count + 1 };
  });
}

/**
 * Executes the complete local PDF processing pipeline for a claimed job:
 * 1. Read PDF metadata & extract text per page via PyMuPDF
 * 2. Fallback to RapidOCR (ONNX CPU) ONLY on scanned/missing-text pages
 * 3. Normalize text & chunk with overlap + section heading metadata
 * 4. Generate local Qwen3-Embedding-0.6B vectors
 * 5. Atomically replace document_chunks with text, embeddings, and PostgreSQL tsvector
 * 6. Mark job & document completed
 */
export async function executeDocumentJob(job: DocumentJobRow): Promise<void> {
  const startTs = Date.now();
  const doc = await documentDb("documents").where("id", job.document_id).first();

  if (!doc || doc.deleted_at) {
    await documentDb("document_jobs")
      .where("id", job.id)
      .update({
        status: "failed",
        error_message: "Dokumen tidak ditemukan atau sudah dihapus.",
        completed_at: documentDb.fn.now(),
        locked_by: null,
        locked_at: null,
        updated_at: documentDb.fn.now(),
      });
    return;
  }

  try {
    const absPath = resolveSafeStoragePath(doc.storage_path);

    // Stage 1: PyMuPDF + conditional RapidOCR
    await documentDb("document_jobs")
      .where("id", job.id)
      .update({
        progress_info: { stage: "extracting_pdf" },
        updated_at: documentDb.fn.now(),
      });

    const extraction = await extractPdfPages(absPath);

    // Stage 2: Chunking
    await documentDb("document_jobs")
      .where("id", job.id)
      .update({
        progress_info: {
          stage: "chunking",
          page_count: extraction.page_count,
          digital_pages: extraction.stats.digital_pages,
          ocr_pages: extraction.stats.ocr_pages,
        },
        updated_at: documentDb.fn.now(),
      });

    const chunks = chunkExtractedPages(extraction.pages);

    // Stage 3: Local Embeddings (Qwen3-Embedding-0.6B)
    await documentDb("document_jobs")
      .where("id", job.id)
      .update({
        progress_info: {
          stage: "generating_embeddings",
          chunk_count: chunks.length,
        },
        updated_at: documentDb.fn.now(),
      });

    // Include original filename & section heading in embedding input so semantic search links titles + body cleanly
    const embedInputs = chunks.map((ch) => {
      const prefix = [
        `Dokumen: ${doc.original_filename}`,
        ch.sectionHeading ? `Bagian: ${ch.sectionHeading}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return `${prefix}\n\n${ch.content}`;
    });

    const embeddingRes =
      chunks.length > 0
        ? await generateLocalEmbeddings(embedInputs)
        : { embeddings: [], dimension: 0, model: "", provider: "", durationMs: 0 };

    // Stage 4: Atomic DB write (replace old chunks cleanly so retries are 100% idempotent)
    const combinedFirstText = extraction.pages
      .slice(0, 2)
      .map((p) => p.text)
      .join("\n");
    const inferredYear =
      doc.document_year ?? inferDocumentYear(doc.original_filename, combinedFirstText);

    await documentDb.transaction(async (trx) => {
      await trx("document_chunks").where("document_id", doc.id).delete();

      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const vec = embeddingRes.embeddings[i];
        const vecLiteral = vec ? toPgVectorLiteral(vec) : null;
        const searchableText = [
          doc.original_filename.replace(/[_\-.]+/g, " "),
          ch.sectionHeading || "",
          ch.content,
        ]
          .filter(Boolean)
          .join("\n");

        await trx.raw(
          `
          INSERT INTO document_chunks (
            id,
            document_id,
            page_number,
            chunk_index,
            section_heading,
            extraction_method,
            token_count,
            content,
            embedding,
            search_vector,
            created_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?::vector,
            setweight(to_tsvector('indonesian', coalesce(?, '')), 'A') ||
            setweight(to_tsvector('simple', coalesce(?, '')), 'A') ||
            setweight(to_tsvector('indonesian', coalesce(?, '')), 'B') ||
            setweight(to_tsvector('simple', coalesce(?, '')), 'C'),
            NOW()
          )
          `,
          [
            crypto.randomUUID(),
            doc.id,
            ch.pageNumber,
            ch.chunkIndex,
            ch.sectionHeading,
            ch.extractionMethod,
            ch.tokenCount,
            ch.content,
            vecLiteral,
            doc.original_filename.replace(/[_\-.]+/g, " "),
            ch.sectionHeading || "",
            searchableText,
            ch.content,
          ]
        );
      }

      const nextMetadata = {
        ...(doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {}),
        pdf: extraction.metadata,
        extraction: {
          ...extraction.stats,
          chunk_count: chunks.length,
          embedding_model: embeddingRes.model || null,
          embedding_dimension: embeddingRes.dimension || null,
          total_pipeline_ms: Date.now() - startTs,
        },
      };

      await trx("documents")
        .where("id", doc.id)
        .update({
          page_count: extraction.page_count,
          document_year: inferredYear,
          metadata: nextMetadata,
          processing_status: "completed",
          processing_error: null,
          processed_at: trx.fn.now(),
          updated_at: trx.fn.now(),
        });

      await trx("document_jobs")
        .where("id", job.id)
        .update({
          status: "completed",
          error_message: null,
          progress_info: {
            stage: "completed",
            page_count: extraction.page_count,
            digital_pages: extraction.stats.digital_pages,
            ocr_pages: extraction.stats.ocr_pages,
            chunk_count: chunks.length,
            total_pipeline_ms: Date.now() - startTs,
          },
          completed_at: trx.fn.now(),
          locked_by: null,
          locked_at: null,
          updated_at: trx.fn.now(),
        });
    });

    console.info(
      `[DocumentWorker] Completed document=${doc.id} pages=${extraction.page_count} (digital=${extraction.stats.digital_pages}, ocr=${extraction.stats.ocr_pages}) chunks=${chunks.length} in ${Date.now() - startTs}ms`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[DocumentWorker] Failed document=${doc.id} job=${job.id}:`, message);

    await documentDb.transaction(async (trx) => {
      await trx("document_jobs")
        .where("id", job.id)
        .update({
          status: "failed",
          error_message: message.slice(0, 4000),
          completed_at: trx.fn.now(),
          locked_by: null,
          locked_at: null,
          updated_at: trx.fn.now(),
        });

      await trx("documents")
        .where("id", doc.id)
        .update({
          processing_status: "failed",
          processing_error: message.slice(0, 4000),
          updated_at: trx.fn.now(),
        });
    });
  }
}

/**
 * Enqueues a processing job safely (idempotent; avoids duplicate queued/running jobs for the same document).
 */
export async function enqueueDocumentJob(
  documentId: string,
  jobType = "process_pdf"
): Promise<{ jobId: string; created: boolean }> {
  const cfg = getDocumentConfig();

  const existing = await documentDb("document_jobs")
    .where("document_id", documentId)
    .whereIn("status", ["queued", "running"])
    .first();

  if (existing) {
    return { jobId: existing.id, created: false };
  }

  const jobId = crypto.randomUUID();
  try {
    await documentDb.transaction(async (trx) => {
      await trx("document_jobs").insert({
        id: jobId,
        document_id: documentId,
        job_type: jobType,
        status: "queued",
        attempt_count: 0,
        max_attempts: cfg.workerMaxAttempts,
        progress_info: { stage: "queued" },
      });

      await trx("documents")
        .where("id", documentId)
        .update({
          processing_status: "pending",
          processing_error: null,
          updated_at: trx.fn.now(),
        });
    });
  } catch (err: any) {
    // Handle race condition against unique partial index uq_document_jobs_active_doc
    if (err?.code === "23505") {
      const active = await documentDb("document_jobs")
        .where("document_id", documentId)
        .whereIn("status", ["queued", "running"])
        .first();
      if (active) return { jobId: active.id, created: false };
    }
    throw err;
  }

  return { jobId, created: true };
}

/**
 * Drains queued jobs up to configured concurrency without blocking HTTP requests.
 */
export function triggerBackgroundWorker(): void {
  if (globalWorkerState.__documentWorkerDrainScheduled) return;
  globalWorkerState.__documentWorkerDrainScheduled = true;

  queueMicrotask(() => {
    globalWorkerState.__documentWorkerDrainScheduled = false;
    void drainQueue();
  });
}

export async function drainQueue(): Promise<number> {
  const cfg = getDocumentConfig();
  let processed = 0;

  while (getActiveCount() < cfg.workerConcurrency) {
    const job = await claimNextJob();
    if (!job) break;

    setActiveCount(getActiveCount() + 1);
    processed += 1;

    // Launch worker slot asynchronously
    void (async () => {
      try {
        await executeDocumentJob(job);
      } finally {
        setActiveCount(Math.max(0, getActiveCount() - 1));
        triggerBackgroundWorker();
      }
    })();
  }

  return processed;
}

/**
 * Synchronously processes a single queued job (useful for CLI worker & deterministic tests).
 */
export async function processNextJobSync(): Promise<boolean> {
  const job = await claimNextJob();
  if (!job) return false;
  await executeDocumentJob(job);
  return true;
}

/**
 * Processes a specific document's queued job synchronously until done (useful in tests).
 */
export async function processDocumentJobNow(documentId: string): Promise<void> {
  const job = await documentDb.transaction(async (trx) => {
    const row = await trx("document_jobs")
      .where("document_id", documentId)
      .where("status", "queued")
      .orderBy("created_at", "asc")
      .forUpdate()
      .skipLocked()
      .first();
    if (!row) return null;

    await trx("document_jobs")
      .where("id", row.id)
      .update({
        status: "running",
        attempt_count: row.attempt_count + 1,
        locked_by: WORKER_ID,
        locked_at: trx.fn.now(),
        started_at: trx.fn.now(),
        error_message: null,
        updated_at: trx.fn.now(),
      });

    await trx("documents")
      .where("id", documentId)
      .update({
        processing_status: "processing",
        processing_error: null,
        updated_at: trx.fn.now(),
      });

    return { ...row, attempt_count: row.attempt_count + 1 } as DocumentJobRow;
  });

  if (!job) return;
  await executeDocumentJob(job);
}

/**
 * Starts the background polling loop (idempotent across hot reloads).
 */
export function ensureWorkerLoopStarted(): void {
  if (globalWorkerState.__documentWorkerPollTimer) return;
  const cfg = getDocumentConfig();

  void recoverStaleLocks().then(() => triggerBackgroundWorker()).catch(() => {});

  globalWorkerState.__documentWorkerPollTimer = setInterval(() => {
    void recoverStaleLocks().catch(() => {});
    triggerBackgroundWorker();
  }, cfg.workerPollIntervalMs);
}

export function stopWorkerLoop(): void {
  if (globalWorkerState.__documentWorkerPollTimer) {
    clearInterval(globalWorkerState.__documentWorkerPollTimer);
    globalWorkerState.__documentWorkerPollTimer = null;
  }
}
