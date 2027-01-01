import { getDocumentConfig, type DocumentSystemConfig } from "../config";

export interface LocalChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LocalChatOptions {
  messages: LocalChatMessage[];
  temperature?: number;
  maxTokens?: number;
  formatJson?: boolean;
  disableThinking?: boolean;
}

export interface LocalChatResult {
  content: string;
  model: string;
  provider: string;
  durationMs: number;
}

export interface LocalEmbeddingResult {
  embeddings: number[][];
  dimension: number;
  model: string;
  provider: string;
  durationMs: number;
}

export interface LocalAiHealth {
  ok: boolean;
  provider: string;
  llm: {
    baseUrl: string;
    model: string;
    ready: boolean;
    error?: string;
  };
  embedding: {
    baseUrl: string;
    model: string;
    ready: boolean;
    dimension?: number;
    expectedDimension: number;
    error?: string;
  };
}

const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "host.docker.internal",
  "ollama",
  "llama-server",
  "llama-llm",
  "llama-embed",
]);

function isPrivateLanIp(hostname: string): boolean {
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  return false;
}

/**
 * Enforces self-hosted / local-only AI runtime guarantee.
 * Never allows document text, queries, or embeddings to leave to external cloud APIs.
 */
export function assertLocalAiUrl(urlString: string, cfg: DocumentSystemConfig): void {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error(`URL AI runtime lokal tidak valid: ${urlString}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Protokol AI runtime tidak didukung: ${parsed.protocol}`);
  }

  if (cfg.allowNonLocalAiHost) return;

  const host = parsed.hostname.toLowerCase();
  if (!LOCAL_HOSTNAMES.has(host) && !isPrivateLanIp(host)) {
    throw new Error(
      `Keamanan privasi: URL AI runtime '${urlString}' bukan host lokal/LAN. Cloud AI eksternal dilarang.`
    );
  }
}

/**
 * Strips any leaked <think>...</think> blocks from Qwen3 responses cleanly.
 */
export function stripQwenThinkBlocks(text: string): string {
  if (!text) return "";
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

/**
 * L2-normalizes an embedding vector so cosine distance in pgvector is always well-behaved.
 */
function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) return vec;
  return vec.map((v) => v / norm);
}

/**
 * Parses embeddings from llama.cpp `/embedding` or OpenAI-compatible `/v1/embeddings`
 * or Ollama `/api/embed` responses.
 * Handles multiple known GGUF / llama.cpp embedding output shapes without silently switching models.
 */
function extractEmbeddingsFromResponse(raw: any): number[][] {
  // 1) Ollama /api/embed -> { embeddings: [[...], ...] }
  if (Array.isArray(raw?.embeddings) && Array.isArray(raw.embeddings[0])) {
    return raw.embeddings.map((v: any) => v.map(Number));
  }

  // 2) OpenAI-compatible /v1/embeddings (llama-server & Ollama /v1/embeddings)
  //    { data: [{ index: 0, embedding: [...] }, ...] }
  if (Array.isArray(raw?.data) && raw.data.length > 0) {
    const sorted = [...raw.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return sorted.map((item: any) => {
      if (Array.isArray(item?.embedding)) {
        // Some llama.cpp builds return [[...]] per item
        const inner = Array.isArray(item.embedding[0])
          ? item.embedding[0]
          : item.embedding;
        return inner.map(Number);
      }
      throw new Error("Format respons embedding /v1/embeddings tidak memiliki array 'embedding'.");
    });
  }

  // 3) Native llama.cpp /embedding -> [{ index: 0, embedding: [[...]] }] or { embedding: [...] }
  if (Array.isArray(raw) && raw.length > 0) {
    return raw.map((item: any) => {
      const emb = item?.embedding;
      if (Array.isArray(emb)) {
        const inner = Array.isArray(emb[0]) ? emb[0] : emb;
        return inner.map(Number);
      }
      throw new Error("Format respons native llama.cpp /embedding tidak valid.");
    });
  }

  if (Array.isArray(raw?.embedding)) {
    const inner = Array.isArray(raw.embedding[0])
      ? raw.embedding[0]
      : raw.embedding;
    return [inner.map(Number)];
  }

  throw new Error(
    `Respons embedding tidak dikenali dari runtime lokal: ${JSON.stringify(raw).slice(0, 300)}`
  );
}

/**
 * Generates embeddings using the local Qwen3-Embedding-0.6B runtime (Ollama ggml/llama.cpp or native llama-server).
 */
export async function generateLocalEmbeddings(
  texts: string[],
  overrideCfg?: Partial<DocumentSystemConfig>
): Promise<LocalEmbeddingResult> {
  const cfg = { ...getDocumentConfig(), ...overrideCfg };
  assertLocalAiUrl(cfg.embeddingBaseUrl, cfg);

  if (!texts.length) {
    return {
      embeddings: [],
      dimension: cfg.embeddingDimension,
      model: cfg.embeddingModel,
      provider: cfg.aiProvider,
      durationMs: 0,
    };
  }

  const start = Date.now();
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += cfg.embeddingBatchSize) {
    const batch = texts.slice(i, i + cfg.embeddingBatchSize).map((t) =>
      t.trim() ? t.trim() : " "
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.embeddingTimeoutMs);

    try {
      let response: Response;

      if (cfg.aiProvider === "ollama") {
        // Ollama runs llama.cpp/ggml locally; /api/embed supports native batching
        response = await fetch(`${cfg.embeddingBaseUrl}/api/embed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: cfg.embeddingModel,
            input: batch,
            truncate: true,
          }),
          signal: controller.signal,
        });
      } else {
        // Native llama.cpp server (`llama-server --embeddings --pooling last`)
        // First try OpenAI-compatible /v1/embeddings, fallback to native /embedding if 404
        response = await fetch(`${cfg.embeddingBaseUrl}/v1/embeddings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: cfg.embeddingModel,
            input: batch,
          }),
          signal: controller.signal,
        });

        if (response.status === 404) {
          response = await fetch(`${cfg.embeddingBaseUrl}/embedding`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: batch }),
            signal: controller.signal,
          });
        }
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(
          `Local embedding runtime (${cfg.aiProvider}) error HTTP ${response.status}: ${errText.slice(0, 300)}`
        );
      }

      const json = await response.json();
      const vectors = extractEmbeddingsFromResponse(json);

      if (vectors.length !== batch.length) {
        throw new Error(
          `Jumlah vektor embedding (${vectors.length}) tidak cocok dengan jumlah input (${batch.length}).`
        );
      }

      for (const vec of vectors) {
        if (vec.length !== cfg.embeddingDimension) {
          throw new Error(
            `Dimensi embedding model '${cfg.embeddingModel}' (${vec.length}) tidak sesuai dengan skema pgvector (${cfg.embeddingDimension}). Sesuaikan DOCUMENT_EMBEDDING_DIM atau migrasi.`
          );
        }
        if (vec.some((n) => !Number.isFinite(n))) {
          throw new Error(
            `Embedding mengandung nilai NaN/Infinity dari model '${cfg.embeddingModel}'.`
          );
        }
        allEmbeddings.push(l2Normalize(vec));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    embeddings: allEmbeddings,
    dimension: allEmbeddings[0]?.length ?? cfg.embeddingDimension,
    model: cfg.embeddingModel,
    provider: cfg.aiProvider,
    durationMs: Date.now() - start,
  };
}

/**
 * Formats an embedding vector as a PostgreSQL pgvector literal: `[0.123,-0.456,...]`.
 */
export function toPgVectorLiteral(vec: number[]): string {
  return `[${vec.map((v) => (Number.isFinite(v) ? v.toFixed(7) : "0")).join(",")}]`;
}

/**
 * Runs a chat completion against local Qwen3 8B (via Ollama ggml/llama.cpp or native llama-server).
 */
export async function generateLocalChatCompletion(
  options: LocalChatOptions,
  overrideCfg?: Partial<DocumentSystemConfig>
): Promise<LocalChatResult> {
  const cfg = { ...getDocumentConfig(), ...overrideCfg };
  assertLocalAiUrl(cfg.llmBaseUrl, cfg);

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.llmTimeoutMs);

  try {
    let response: Response;
    let content = "";

    if (cfg.aiProvider === "ollama") {
      // Ollama native /api/chat supports explicit `think: false` for fast, deterministic Qwen3 output
      response = await fetch(`${cfg.llmBaseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: cfg.llmModel,
          messages: options.messages,
          stream: false,
          think: options.disableThinking === false ? true : false,
          ...(options.formatJson ? { format: "json" } : {}),
          options: {
            temperature: options.temperature ?? cfg.llmTemperature,
            ...(options.maxTokens ? { num_predict: options.maxTokens } : {}),
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(
          `Local LLM runtime (ollama) error HTTP ${response.status}: ${errText.slice(0, 300)}`
        );
      }

      const json = (await response.json()) as any;
      content = stripQwenThinkBlocks(String(json?.message?.content ?? ""));
    } else {
      // Native llama.cpp HTTP server (/v1/chat/completions)
      const messages = options.messages.map((m, idx) => {
        if (
          options.disableThinking !== false &&
          idx === options.messages.length - 1 &&
          m.role === "user" &&
          !m.content.includes("/no_think")
        ) {
          return { ...m, content: `${m.content}\n/no_think` };
        }
        return m;
      });

      response = await fetch(`${cfg.llmBaseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: cfg.llmModel,
          messages,
          stream: false,
          temperature: options.temperature ?? cfg.llmTemperature,
          ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
          ...(options.formatJson
            ? { response_format: { type: "json_object" } }
            : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(
          `Local LLM runtime (llamacpp) error HTTP ${response.status}: ${errText.slice(0, 300)}`
        );
      }

      const json = (await response.json()) as any;
      content = stripQwenThinkBlocks(
        String(json?.choices?.[0]?.message?.content ?? "")
      );
    }

    return {
      content,
      model: cfg.llmModel,
      provider: cfg.aiProvider,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies connectivity and model compatibility for both LLM and Embedding local runtimes.
 */
export async function checkLocalAiHealth(): Promise<LocalAiHealth> {
  const cfg = getDocumentConfig();

  const llmStatus: LocalAiHealth["llm"] = {
    baseUrl: cfg.llmBaseUrl,
    model: cfg.llmModel,
    ready: false,
  };
  const embedStatus: LocalAiHealth["embedding"] = {
    baseUrl: cfg.embeddingBaseUrl,
    model: cfg.embeddingModel,
    ready: false,
    expectedDimension: cfg.embeddingDimension,
  };

  try {
    assertLocalAiUrl(cfg.llmBaseUrl, cfg);
    if (cfg.aiProvider === "ollama") {
      const res = await fetch(`${cfg.llmBaseUrl}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      const names = (json.models ?? []).map((m) => m.name || "");
      const found = names.some(
        (n) => n === cfg.llmModel || n.startsWith(`${cfg.llmModel}:`)
      );
      llmStatus.ready = found;
      if (!found) {
        llmStatus.error = `Model '${cfg.llmModel}' belum terpasang di Ollama lokal. Tersedia: ${names.join(", ") || "kosong"}`;
      }
    } else {
      const res = await fetch(`${cfg.llmBaseUrl}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      llmStatus.ready = res.ok;
      if (!res.ok) llmStatus.error = `llama-server /health HTTP ${res.status}`;
    }
  } catch (err) {
    llmStatus.error = err instanceof Error ? err.message : String(err);
  }

  try {
    assertLocalAiUrl(cfg.embeddingBaseUrl, cfg);
    const probe = await generateLocalEmbeddings(["health check"], {
      embeddingTimeoutMs: 15_000,
    });
    embedStatus.ready = probe.dimension === cfg.embeddingDimension;
    embedStatus.dimension = probe.dimension;
  } catch (err) {
    embedStatus.error = err instanceof Error ? err.message : String(err);
  }

  return {
    ok: llmStatus.ready && embedStatus.ready,
    provider: cfg.aiProvider,
    llm: llmStatus,
    embedding: embedStatus,
  };
}
