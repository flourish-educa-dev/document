import path from "node:path";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNumber(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export type LocalAiProvider = "ollama" | "llamacpp";

export interface DocumentSystemConfig {
  dbSchema: string;
  matrixSchema: string;
  storageRoot: string;
  maxFileSizeBytes: number;
  storageQuotaBytes: number;
  pythonBin: string;
  pdfProcessorScript: string;
  ocrMinCharsPerPage: number;
  ocrRenderDpi: number;
  ocrModelDir: string;
  chunkTargetTokens: number;
  chunkOverlapTokens: number;
  chunkMaxTokens: number;
  workerConcurrency: number;
  workerPollIntervalMs: number;
  workerMaxAttempts: number;
  workerStaleLockMs: number;
  aiProvider: LocalAiProvider;
  llmBaseUrl: string;
  llmModel: string;
  llmTemperature: number;
  llmTimeoutMs: number;
  embeddingBaseUrl: string;
  embeddingModel: string;
  embeddingDimension: number;
  embeddingTimeoutMs: number;
  embeddingBatchSize: number;
  allowNonLocalAiHost: boolean;
  hybridFtsWeight: number;
  hybridVectorWeight: number;
  hybridRrfK: number;
  hybridTopK: number;
}

const DEFAULT_PYTHON_BIN = path.join(
  process.cwd(),
  "app",
  "document",
  "_backend",
  "python",
  ".venv",
  "bin",
  "python3"
);

const DEFAULT_PDF_SCRIPT = path.join(
  process.cwd(),
  "app",
  "document",
  "_backend",
  "python",
  "pdf_processor.py"
);

const DEFAULT_OCR_MODEL_DIR = path.join(
  process.cwd(),
  "app",
  "document",
  "_backend",
  "python",
  "models"
);

const DEFAULT_STORAGE_ROOT = path.join(
  process.cwd(),
  "storage",
  "document",
  "files"
);

export function getDocumentConfig(): DocumentSystemConfig {
  const providerRaw = (process.env.DOCUMENT_AI_PROVIDER || "ollama")
    .trim()
    .toLowerCase();
  const aiProvider: LocalAiProvider =
    providerRaw === "llamacpp" || providerRaw === "llama.cpp"
      ? "llamacpp"
      : "ollama";

  const defaultBaseUrl =
    aiProvider === "llamacpp"
      ? "http://127.0.0.1:8081"
      : "http://127.0.0.1:11434";

  const defaultEmbedBaseUrl =
    aiProvider === "llamacpp"
      ? "http://127.0.0.1:8082"
      : process.env.DOCUMENT_LLM_BASE_URL?.trim() || defaultBaseUrl;

  const maxFileSizeMb = parsePositiveInt(
    process.env.DOCUMENT_MAX_FILE_SIZE_MB,
    50
  );
  const storageQuotaGb = parsePositiveInt(
    process.env.DOCUMENT_STORAGE_QUOTA_GB,
    50
  );

  return {
    dbSchema: (process.env.DOCUMENT_DB_SCHEMA || "document").trim(),
    matrixSchema: (process.env.MATRIX_DB_SCHEMA || "matrix").trim(),
    storageRoot:
      process.env.DOCUMENT_STORAGE_DIR?.trim() || DEFAULT_STORAGE_ROOT,
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    storageQuotaBytes: storageQuotaGb * 1024 * 1024 * 1024,
    pythonBin: process.env.DOCUMENT_PYTHON_BIN?.trim() || DEFAULT_PYTHON_BIN,
    pdfProcessorScript:
      process.env.DOCUMENT_PDF_SCRIPT?.trim() || DEFAULT_PDF_SCRIPT,
    ocrMinCharsPerPage: parsePositiveInt(
      process.env.DOCUMENT_OCR_MIN_CHARS,
      40
    ),
    ocrRenderDpi: parsePositiveInt(process.env.DOCUMENT_OCR_DPI, 200),
    ocrModelDir:
      process.env.DOCUMENT_OCR_MODEL_DIR?.trim() || DEFAULT_OCR_MODEL_DIR,
    chunkTargetTokens: parsePositiveInt(
      process.env.DOCUMENT_CHUNK_TARGET_TOKENS,
      600
    ),
    chunkOverlapTokens: parsePositiveInt(
      process.env.DOCUMENT_CHUNK_OVERLAP_TOKENS,
      100
    ),
    chunkMaxTokens: parsePositiveInt(
      process.env.DOCUMENT_CHUNK_MAX_TOKENS,
      800
    ),
    workerConcurrency: parsePositiveInt(
      process.env.DOCUMENT_WORKER_CONCURRENCY,
      2
    ),
    workerPollIntervalMs: parsePositiveInt(
      process.env.DOCUMENT_WORKER_POLL_MS,
      3000
    ),
    workerMaxAttempts: parsePositiveInt(
      process.env.DOCUMENT_WORKER_MAX_ATTEMPTS,
      3
    ),
    workerStaleLockMs: parsePositiveInt(
      process.env.DOCUMENT_WORKER_STALE_LOCK_MS,
      10 * 60 * 1000
    ),
    aiProvider,
    llmBaseUrl: (
      process.env.DOCUMENT_LLM_BASE_URL?.trim() || defaultBaseUrl
    ).replace(/\/+$/, ""),
    llmModel: process.env.DOCUMENT_LLM_MODEL?.trim() || "qwen3:8b",
    llmTemperature: parseNumber(process.env.DOCUMENT_LLM_TEMPERATURE, 0.2),
    llmTimeoutMs: parsePositiveInt(
      process.env.DOCUMENT_LLM_TIMEOUT_MS,
      120_000
    ),
    embeddingBaseUrl: (
      process.env.DOCUMENT_EMBEDDING_BASE_URL?.trim() || defaultEmbedBaseUrl
    ).replace(/\/+$/, ""),
    embeddingModel:
      process.env.DOCUMENT_EMBEDDING_MODEL?.trim() || "qwen3-embedding:0.6b",
    embeddingDimension: parsePositiveInt(
      process.env.DOCUMENT_EMBEDDING_DIM,
      1024
    ),
    embeddingTimeoutMs: parsePositiveInt(
      process.env.DOCUMENT_EMBEDDING_TIMEOUT_MS,
      60_000
    ),
    embeddingBatchSize: parsePositiveInt(
      process.env.DOCUMENT_EMBEDDING_BATCH_SIZE,
      8
    ),
    allowNonLocalAiHost:
      String(process.env.DOCUMENT_ALLOW_NONLOCAL_AI_HOST || "")
        .trim()
        .toLowerCase() === "true",
    hybridFtsWeight: parseNumber(process.env.DOCUMENT_HYBRID_FTS_WEIGHT, 0.45),
    hybridVectorWeight: parseNumber(
      process.env.DOCUMENT_HYBRID_VECTOR_WEIGHT,
      0.55
    ),
    hybridRrfK: parsePositiveInt(process.env.DOCUMENT_HYBRID_RRF_K, 40),
    hybridTopK: parsePositiveInt(process.env.DOCUMENT_HYBRID_TOP_K, 8),
  };
}
