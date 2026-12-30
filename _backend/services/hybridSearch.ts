import { getDocumentConfig } from "../config";
import { documentDb } from "../databases/db";
import {
  applyDocumentAccessFilter,
  type DocumentAccessContext,
} from "./accessControl";
import { generateLocalEmbeddings, toPgVectorLiteral } from "./localAiRuntime";

export interface HybridSearchFilters {
  folderId?: string;
  category?: string;
  year?: number;
  tags?: string[];
  documentIds?: string[];
}

export interface HybridSearchParams {
  query: string;
  keywords?: string[];
  filters?: HybridSearchFilters;
  limit?: number;
  mode?: "hybrid" | "fts" | "vector";
}

export interface HybridSearchChunkResult {
  chunk_id: string;
  document_id: string;
  original_filename: string;
  folder_id: string | null;
  category: string;
  document_year: number | null;
  tags: string[];
  page_number: number;
  chunk_index: number;
  section_heading: string | null;
  extraction_method: string;
  content: string;
  excerpt: string;
  score: number;
  fts_score: number;
  vector_score: number;
  fts_rank: number | null;
  vector_rank: number | null;
  preview_url: string;
  download_url: string;
}

export interface HybridSearchResponse {
  query: string;
  mode: "hybrid" | "fts" | "vector";
  total: number;
  took_ms: number;
  results: HybridSearchChunkResult[];
}

function buildExcerpt(content: string, query: string, maxLen = 360): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;

  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9à-ÿ]+/i)
    .filter((t) => t.length >= 3);

  const lower = clean.toLowerCase();
  let bestPos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
      bestPos = idx;
    }
  }

  if (bestPos <= 40) {
    return `${clean.slice(0, maxLen).trim()}...`;
  }

  const start = Math.max(0, bestPos - 80);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < clean.length ? "..." : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

function applyMetadataFilters(
  qb: any,
  filters?: HybridSearchFilters,
  alias = "d"
): void {
  if (!filters) return;
  if (filters.folderId) {
    qb.where(`${alias}.folder_id`, filters.folderId);
  }
  if (filters.category) {
    qb.where(`${alias}.category`, filters.category);
  }
  if (filters.year && Number.isFinite(filters.year)) {
    qb.where(`${alias}.document_year`, Number(filters.year));
  }
  if (Array.isArray(filters.documentIds) && filters.documentIds.length > 0) {
    qb.whereIn(`${alias}.id`, filters.documentIds);
  }
  if (Array.isArray(filters.tags) && filters.tags.length > 0) {
    qb.where(function (this: any) {
      filters.tags!.forEach((tag, idx) => {
        const clause = `(${alias}.tags @> ?::jsonb)`;
        const val = JSON.stringify([tag]);
        if (idx === 0) this.whereRaw(clause, [val]);
        else this.orWhereRaw(clause, [val]);
      });
    });
  }
}

/**
 * Builds a flexible OR-joined PostgreSQL tsquery string from Indonesian/English query + expanded keywords.
 */
function buildFlexibleTsQueryText(query: string, keywords?: string[]): string {
  const combined = [query, ...(keywords ?? [])].join(" ");
  const tokens = Array.from(
    new Set(
      combined
        .toLowerCase()
        .replace(/[^a-z0-9à-ÿ\s]/gi, " ")
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
    )
  ).slice(0, 24);

  return tokens.join(" ");
}

/**
 * Executes Full-Text Search (PostgreSQL tsvector), Vector Search (pgvector cosine),
 * or Hybrid Search (weighted Reciprocal Rank Fusion + normalized score fusion),
 * ALWAYS enforcing tenant + RBAC document access control at the SQL layer.
 */
export async function searchDocumentChunks(
  ctx: DocumentAccessContext,
  params: HybridSearchParams
): Promise<HybridSearchResponse> {
  const start = Date.now();
  const cfg = getDocumentConfig();
  const mode = params.mode ?? "hybrid";
  const limit = Math.min(Math.max(params.limit ?? cfg.hybridTopK, 1), 30);
  const candidatePool = Math.max(limit * 4, 24);
  const rawQuery = (params.query || "").trim();

  if (!rawQuery) {
    return { query: "", mode, total: 0, took_ms: 0, results: [] };
  }

  const ftsQueryInput = buildFlexibleTsQueryText(rawQuery, params.keywords);
  const orTsQueryTerms = ftsQueryInput
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `${t}:*`)
    .join(" | ");

  const ftsPromise =
    mode === "fts" || mode === "hybrid"
      ? (async () => {
          if (!ftsQueryInput) return [];
          const qb = documentDb("document_chunks as c")
            .join("documents as d", "d.id", "c.document_id")
            .whereNull("d.deleted_at")
            .where("d.processing_status", "completed")
            .select(
              "c.id as chunk_id",
              "c.document_id",
              "d.original_filename",
              "d.folder_id",
              "d.category",
              "d.document_year",
              "d.tags",
              "c.page_number",
              "c.chunk_index",
              "c.section_heading",
              "c.extraction_method",
              "c.content",
              documentDb.raw(
                `(
                  ts_rank_cd(c.search_vector, websearch_to_tsquery('indonesian', ?)) * 1.4 +
                  ts_rank_cd(c.search_vector, to_tsquery('indonesian', ?)) * 0.8 +
                  ts_rank_cd(c.search_vector, to_tsquery('simple', ?)) * 0.6
                ) AS fts_score`,
                [rawQuery, orTsQueryTerms, orTsQueryTerms]
              )
            )
            .whereRaw(
              `(
                c.search_vector @@ websearch_to_tsquery('indonesian', ?)
                OR c.search_vector @@ to_tsquery('indonesian', ?)
                OR c.search_vector @@ to_tsquery('simple', ?)
              )`,
              [rawQuery, orTsQueryTerms, orTsQueryTerms]
            );

          applyDocumentAccessFilter(qb, ctx, "d");
          applyMetadataFilters(qb, params.filters, "d");

          return await qb
            .orderBy("fts_score", "desc")
            .limit(candidatePool);
        })()
      : Promise.resolve([]);

  const vectorPromise =
    mode === "vector" || mode === "hybrid"
      ? (async () => {
          const embedText =
            params.keywords && params.keywords.length > 0
              ? `${rawQuery}\nKata kunci: ${params.keywords.join(", ")}`
              : rawQuery;
          const embRes = await generateLocalEmbeddings([embedText]);
          const vec = embRes.embeddings[0];
          if (!vec) return [];
          const vecLiteral = toPgVectorLiteral(vec);

          const qb = documentDb("document_chunks as c")
            .join("documents as d", "d.id", "c.document_id")
            .whereNull("d.deleted_at")
            .where("d.processing_status", "completed")
            .whereNotNull("c.embedding")
            .select(
              "c.id as chunk_id",
              "c.document_id",
              "d.original_filename",
              "d.folder_id",
              "d.category",
              "d.document_year",
              "d.tags",
              "c.page_number",
              "c.chunk_index",
              "c.section_heading",
              "c.extraction_method",
              "c.content",
              documentDb.raw(
                `GREATEST(0, 1 - (c.embedding <=> ?::vector)) AS vector_score`,
                [vecLiteral]
              )
            );

          applyDocumentAccessFilter(qb, ctx, "d");
          applyMetadataFilters(qb, params.filters, "d");

          return await qb
            .orderByRaw(`c.embedding <=> ?::vector ASC`, [vecLiteral])
            .limit(candidatePool);
        })()
      : Promise.resolve([]);

  const [ftsRows, vectorRows] = await Promise.all([ftsPromise, vectorPromise]);

  // Merge candidates by chunk_id and compute transparent Hybrid Score:
  // Weighted Reciprocal Rank Fusion (RRF) + normalized raw cosine & FTS signal.
  type MergedItem = {
    row: any;
    ftsScore: number;
    vectorScore: number;
    ftsRank: number | null;
    vectorRank: number | null;
  };

  const merged = new Map<string, MergedItem>();
  const maxFts = Math.max(
    0.0001,
    ...ftsRows.map((r: any) => Number(r.fts_score || 0))
  );

  ftsRows.forEach((row: any, idx: number) => {
    merged.set(row.chunk_id, {
      row,
      ftsScore: Number(row.fts_score || 0),
      vectorScore: 0,
      ftsRank: idx + 1,
      vectorRank: null,
    });
  });

  vectorRows.forEach((row: any, idx: number) => {
    const existing = merged.get(row.chunk_id);
    if (existing) {
      existing.vectorScore = Number(row.vector_score || 0);
      existing.vectorRank = idx + 1;
    } else {
      merged.set(row.chunk_id, {
        row,
        ftsScore: 0,
        vectorScore: Number(row.vector_score || 0),
        ftsRank: null,
        vectorRank: idx + 1,
      });
    }
  });

  const k = cfg.hybridRrfK;
  const ftsW = mode === "fts" ? 1 : mode === "vector" ? 0 : cfg.hybridFtsWeight;
  const vecW = mode === "vector" ? 1 : mode === "fts" ? 0 : cfg.hybridVectorWeight;

  const scored: HybridSearchChunkResult[] = Array.from(merged.values()).map(
    (item) => {
      const ftsNorm = item.ftsScore > 0 ? Math.min(1, item.ftsScore / maxFts) : 0;
      const vecNorm = Math.max(0, Math.min(1, item.vectorScore));

      // RRF component normalized to [0..1] scale relative to rank 1
      const maxRrf = (ftsW + vecW) / (k + 1);
      const rrfRaw =
        (item.ftsRank ? ftsW / (k + item.ftsRank) : 0) +
        (item.vectorRank ? vecW / (k + item.vectorRank) : 0);
      const rrfNorm = maxRrf > 0 ? rrfRaw / maxRrf : 0;

      // Direct signal component
      const directScore = ftsW * ftsNorm + vecW * vecNorm;

      // Combined measurable score (0..1)
      let finalScore =
        mode === "fts"
          ? ftsNorm
          : mode === "vector"
            ? vecNorm
            : 0.45 * rrfNorm + 0.55 * directScore;

      // Slight boost when BOTH keyword and semantic search agree on the same chunk
      if (mode === "hybrid" && item.ftsRank !== null && item.vectorRank !== null) {
        finalScore = Math.min(1, finalScore * 1.12);
      }

      const docId = String(item.row.document_id);
      const pageNum = Number(item.row.page_number);

      return {
        chunk_id: String(item.row.chunk_id),
        document_id: docId,
        original_filename: String(item.row.original_filename),
        folder_id: item.row.folder_id ? String(item.row.folder_id) : null,
        category: String(item.row.category || "general"),
        document_year:
          item.row.document_year !== null && item.row.document_year !== undefined
            ? Number(item.row.document_year)
            : null,
        tags: Array.isArray(item.row.tags) ? item.row.tags : [],
        page_number: pageNum,
        chunk_index: Number(item.row.chunk_index),
        section_heading: item.row.section_heading
          ? String(item.row.section_heading)
          : null,
        extraction_method: String(item.row.extraction_method || "pymupdf"),
        content: String(item.row.content),
        excerpt: buildExcerpt(String(item.row.content), rawQuery),
        score: Number(finalScore.toFixed(4)),
        fts_score: Number(item.ftsScore.toFixed(4)),
        vector_score: Number(item.vectorScore.toFixed(4)),
        fts_rank: item.ftsRank,
        vector_rank: item.vectorRank,
        preview_url: `/document/api/documents/${docId}/download?inline=1#page=${pageNum}`,
        download_url: `/document/api/documents/${docId}/download`,
      };
    }
  );

  scored.sort((a, b) => b.score - a.score);

  // Filter out very weak vector-only noise if in hybrid/vector mode and score is negligible
  const filtered = scored.filter((item) => {
    if (mode === "fts") return item.fts_score > 0;
    if (item.fts_rank !== null) return true;
    return item.vector_score >= 0.25;
  });

  const topResults = filtered.slice(0, limit);

  return {
    query: rawQuery,
    mode,
    total: topResults.length,
    took_ms: Date.now() - start,
    results: topResults,
  };
}
