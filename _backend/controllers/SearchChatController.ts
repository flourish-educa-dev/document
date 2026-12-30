import { Elysia } from "elysia";
import be from "@/externals/utils/be";
import { LoadAuth } from "@/internals/utils/elysia";
import {
  buildDocumentAccessContext,
  canSearchDocumentsFromChatbot,
} from "../services/accessControl";
import { answerDocumentQuestion } from "../services/documentChatbot";
import {
  searchDocumentChunks,
  type HybridSearchFilters,
} from "../services/hybridSearch";

function parseFilters(raw: any): HybridSearchFilters {
  if (!raw || typeof raw !== "object") return {};
  const filters: HybridSearchFilters = {};
  if (typeof raw.folder_id === "string" && raw.folder_id.trim()) {
    filters.folderId = raw.folder_id.trim();
  }
  if (typeof raw.category === "string" && raw.category.trim()) {
    filters.category = raw.category.trim();
  }
  if (raw.year !== undefined && raw.year !== null && String(raw.year).trim()) {
    const y = Number.parseInt(String(raw.year), 10);
    if (Number.isFinite(y)) filters.year = y;
  }
  if (Array.isArray(raw.tags)) {
    filters.tags = raw.tags.map(String).filter(Boolean);
  }
  if (Array.isArray(raw.document_ids)) {
    filters.documentIds = raw.document_ids.map(String).filter(Boolean);
  }
  return filters;
}

const SearchChatController = new Elysia()
  .use(LoadAuth)
  .guard(
    {
      beforeHandle: ({ auth }) => {
        if (!auth?.user?.id) return be.abort(401, "Unauthorized");
        if (!canSearchDocumentsFromChatbot(auth.user as any)) {
          return be.abort(
            403,
            "Anda tidak memiliki hak akses untuk mencari atau menanyakan dokumen."
          );
        }
      },
    },
    (app) =>
      app
        .get("/search", async ({ auth, query }) => {
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const q = (query ?? {}) as Record<string, string | undefined>;
          const text = (q.q || q.query || "").trim();
          if (!text) {
            return be.abort(422, "Parameter pencarian 'q' wajib diisi.");
          }

          const mode =
            q.mode === "fts" || q.mode === "vector" ? q.mode : "hybrid";
          const limit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
          const keywords = q.keywords
            ? q.keywords
                .split(",")
                .map((k) => k.trim())
                .filter(Boolean)
            : undefined;

          return await searchDocumentChunks(ctx, {
            query: text,
            keywords,
            mode,
            limit,
            filters: parseFilters({
              folder_id: q.folder_id,
              category: q.category,
              year: q.year,
              tags: q.tags ? q.tags.split(",").map((t) => t.trim()) : undefined,
            }),
          });
        })
        .post("/search", async ({ auth, body }) => {
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const payload = (body ?? {}) as Record<string, any>;
          const text = String(payload.query || payload.q || "").trim();
          if (!text) {
            return be.abort(422, "Field 'query' wajib diisi.");
          }

          const mode =
            payload.mode === "fts" || payload.mode === "vector"
              ? payload.mode
              : "hybrid";
          const limit =
            typeof payload.limit === "number" ? payload.limit : undefined;
          const keywords = Array.isArray(payload.keywords)
            ? payload.keywords.map(String).filter(Boolean)
            : undefined;

          return await searchDocumentChunks(ctx, {
            query: text,
            keywords,
            mode,
            limit,
            filters: parseFilters(payload.filters ?? payload),
          });
        })
        .post("/chat", async ({ auth, body }) => {
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const payload = (body ?? {}) as Record<string, any>;
          const query = String(payload.query || payload.message || "").trim();

          if (!query) {
            return be.abort(422, "Pertanyaan ('query') wajib diisi.");
          }
          if (query.length > 2000) {
            return be.abort(422, "Pertanyaan terlalu panjang (maksimal 2000 karakter).");
          }

          const history = Array.isArray(payload.history)
            ? payload.history
                .filter(
                  (h: any) =>
                    h &&
                    (h.role === "user" || h.role === "assistant") &&
                    typeof h.content === "string"
                )
                .map((h: any) => ({ role: h.role, content: h.content }))
            : undefined;

          return await answerDocumentQuestion(ctx, {
            query,
            history,
            filters: parseFilters(payload.filters),
            topK: typeof payload.topK === "number" ? payload.topK : undefined,
          });
        })
  );

export default SearchChatController;
