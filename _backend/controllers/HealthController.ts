import fs from "node:fs";
import { Elysia } from "elysia";
import { getDocumentConfig } from "../config";
import { documentDb } from "../databases/db";
import { checkLocalAiHealth } from "../services/localAiRuntime";
import { checkPdfProcessorHealth } from "../services/pdfPipeline";

const HealthController = new Elysia().get("/health", async ({ set }) => {
  const cfg = getDocumentConfig();

  const dbCheck: { ok: boolean; pgvector?: boolean; schema?: string; error?: string } = {
    ok: false,
    schema: cfg.dbSchema,
  };
  const queueStats: Record<string, number> = {};

  try {
    await documentDb.raw("SELECT 1");
    const ext = await documentDb.raw(
      "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector'"
    );
    dbCheck.ok = true;
    dbCheck.pgvector = Boolean(ext.rows?.length);

    const jobCounts = await documentDb("document_jobs")
      .select("status")
      .count("* as count")
      .groupBy("status");
    for (const row of jobCounts) {
      queueStats[String(row.status)] = Number(row.count || 0);
    }
  } catch (err) {
    dbCheck.error = err instanceof Error ? err.message : String(err);
  }

  fs.mkdirSync(cfg.storageRoot, { recursive: true });
  const storageWritable = (() => {
    try {
      fs.accessSync(cfg.storageRoot, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  })();

  const [pdfCheck, aiCheck] = await Promise.all([
    checkPdfProcessorHealth(),
    checkLocalAiHealth(),
  ]);

  const ok = Boolean(dbCheck.ok && dbCheck.pgvector && storageWritable && pdfCheck.ok && aiCheck.ok);
  if (!ok) {
    set.status = 503;
  }

  return {
    ok,
    timestamp: new Date().toISOString(),
    database: dbCheck,
    storage: {
      ok: storageWritable,
      path: cfg.storageRoot,
      max_file_size_mb: Math.round(cfg.maxFileSizeBytes / (1024 * 1024)),
    },
    pdf_ocr: pdfCheck,
    ai_runtime: aiCheck,
    worker: {
      concurrency: cfg.workerConcurrency,
      poll_interval_ms: cfg.workerPollIntervalMs,
      queue: queueStats,
    },
  };
});

export default HealthController;
