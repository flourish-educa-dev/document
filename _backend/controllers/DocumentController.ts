import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Elysia } from "elysia";
import be from "@/externals/utils/be";
import general from "@/externals/utils/general";
import { LoadAuth } from "@/internals/utils/elysia";
import { documentDb } from "../databases/db";
import {
  applyDocumentAccessFilter,
  buildDocumentAccessContext,
  canAccessDocumentModule,
  canDeleteDocument,
  canReadDocumentRecord,
  canWriteDocument,
} from "../services/accessControl";
import {
  deleteStoredPdfFile,
  resolveSafeStoragePath,
  sanitizeOriginalFilename,
  storedPdfExists,
  storePdfFile,
} from "../services/storage";
import {
  enqueueDocumentJob,
  triggerBackgroundWorker,
} from "../services/worker";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTagsInput(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(raw.map((v) => String(v).trim()).filter(Boolean))
    ).slice(0, 20);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith("[")) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parseTagsInput(parsed);
    } catch {
      // fall through to comma split
    }
  }
  return Array.from(
    new Set(
      str
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 20);
}

function parseIntArray(raw: unknown): number[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  const str = String(raw).trim();
  if (!str) return [];
  try {
    const parsed = JSON.parse(str);
    if (Array.isArray(parsed)) return parseIntArray(parsed);
  } catch {
    return str
      .split(",")
      .map((v) => Number(v.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  }
  return [];
}

function serializeDocumentRow(row: any) {
  const filename = String(row.original_filename || "document.pdf");
  const ext = (path.extname(filename).replace(/^\./, "").toLowerCase() || "pdf") as string;
  const sizeBytes = Number(row.file_size || 0);
  const updatedDate = row.updated_at ? new Date(row.updated_at) : new Date();

  return {
    id: String(row.id),
    tenant_id: Number(row.tenant_id),
    owner_id: Number(row.owner_id),
    folder_id: row.folder_id ? String(row.folder_id) : null,
    folder_slug: row.folder_slug ? String(row.folder_slug) : null,
    original_filename: filename,
    name: filename,
    extension: ext,
    mime_type: String(row.mime_type || "application/pdf"),
    file_size: sizeBytes,
    size_formatted: general.formatFileSize(sizeBytes),
    checksum: String(row.checksum || ""),
    page_count:
      row.page_count !== null && row.page_count !== undefined
        ? Number(row.page_count)
        : null,
    category: String(row.category || "general"),
    tags: Array.isArray(row.tags) ? row.tags : [],
    document_year:
      row.document_year !== null && row.document_year !== undefined
        ? Number(row.document_year)
        : null,
    visibility: String(row.visibility || "tenant"),
    allowed_roles: Array.isArray(row.allowed_roles) ? row.allowed_roles : [],
    allowed_user_ids: Array.isArray(row.allowed_user_ids) ? row.allowed_user_ids : [],
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    processing_status: String(row.processing_status || "pending"),
    processing_error: row.processing_error ? String(row.processing_error) : null,
    processed_at: row.processed_at ? new Date(row.processed_at).toISOString() : null,
    uploaded_by: String(row.owner_name || "Pengguna"),
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    updated_at: updatedDate.toISOString(),
    updated_at_formatted: updatedDate
      .toISOString()
      .replace("T", " ")
      .slice(0, 16),
    deleted_at: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    preview_url: `/document/api/documents/${row.id}/download?inline=1`,
    download_url: `/document/api/documents/${row.id}/download`,
  };
}

/**
 * Collects a folder ID and all its descendant folder IDs so clicking a parent folder
 * can optionally list its direct or nested files cleanly.
 */
async function resolveFolderIdOrSlug(
  tenantId: number,
  folderParam: string
): Promise<string | null> {
  if (UUID_REGEX.test(folderParam)) {
    const row = await documentDb("document_folders")
      .where("tenant_id", tenantId)
      .where("id", folderParam)
      .whereNull("deleted_at")
      .first();
    return row ? String(row.id) : null;
  }
  const bySlug = await documentDb("document_folders")
    .where("tenant_id", tenantId)
    .where("slug", folderParam)
    .whereNull("deleted_at")
    .first();
  return bySlug ? String(bySlug.id) : null;
}

const DocumentController = new Elysia({ prefix: "/documents" })
  .use(LoadAuth)
  .guard(
    {
      beforeHandle: ({ auth }) => {
        if (!auth?.user?.id) return be.abort(401, "Unauthorized");
        if (!canAccessDocumentModule(auth.user as any)) {
          return be.abort(403, "Anda tidak memiliki akses ke modul E-Dokumen.");
        }
      },
    },
    (app) =>
      app
        // LIST documents with search, metadata filters, pagination, and RBAC
        .get("/", async ({ auth, query }) => {
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const q = (query ?? {}) as Record<string, string | undefined>;

          const page = Math.max(1, Number.parseInt(q.page || "1", 10) || 1);
          const perPage = Math.min(
            100,
            Math.max(1, Number.parseInt(q.per_page || "50", 10) || 50)
          );
          const isTrash =
            q.trashed === "true" || q.trashed === "1" || q.folder_id === "trash";

          const baseQb = documentDb("documents as d")
            .leftJoin("users as u", "u.id", "d.owner_id")
            .leftJoin("document_folders as f", "f.id", "d.folder_id");

          applyDocumentAccessFilter(baseQb, ctx, "d");

          if (isTrash) {
            baseQb.whereNotNull("d.deleted_at");
          } else {
            baseQb.whereNull("d.deleted_at");
          }

          if (!isTrash && q.folder_id && q.folder_id !== "all") {
            const resolvedFolder = await resolveFolderIdOrSlug(
              ctx.tenantId,
              q.folder_id
            );
            if (!resolvedFolder) {
              return {
                data: [],
                paginate: { total: 0, page, per_page: perPage, last_page: 1 },
              };
            }
            // If root folder 'f-root' is selected, show all non-trashed files
            const folderRow = await documentDb("document_folders")
              .where("id", resolvedFolder)
              .first();
            if (folderRow?.slug !== "f-root") {
              baseQb.where("d.folder_id", resolvedFolder);
            }
          }

          if (q.category) {
            baseQb.where("d.category", q.category);
          }
          if (q.processing_status) {
            baseQb.where("d.processing_status", q.processing_status);
          }
          if (q.document_year) {
            const yr = Number.parseInt(q.document_year, 10);
            if (Number.isFinite(yr)) baseQb.where("d.document_year", yr);
          }
          if (q.visibility) {
            baseQb.where("d.visibility", q.visibility);
          }
          if (q.tag) {
            baseQb.whereRaw(`(d.tags @> ?::jsonb)`, [JSON.stringify([q.tag])]);
          }
          if (q.search && q.search.trim()) {
            const term = `%${q.search.trim()}%`;
            baseQb.where(function () {
              this.whereILike("d.original_filename", term).orWhereRaw(
                `d.tags::text ILIKE ?`,
                [term]
              );
            });
          }

          const countRes = await baseQb.clone().count("d.id as total").first();
          const total = Number(countRes?.total || 0);

          const allowedSortCols: Record<string, string> = {
            created_at: "d.created_at",
            updated_at: "d.updated_at",
            original_filename: "d.original_filename",
            file_size: "d.file_size",
            document_year: "d.document_year",
            processing_status: "d.processing_status",
          };
          const sortCol = allowedSortCols[q.sort_by || ""] || "d.created_at";
          const sortDir = q.sort_dir?.toLowerCase() === "asc" ? "asc" : "desc";

          const rows = await baseQb
            .clone()
            .select("d.*", "u.name as owner_name", "f.slug as folder_slug")
            .orderBy(sortCol, sortDir)
            .offset((page - 1) * perPage)
            .limit(perPage);

          return {
            data: rows.map(serializeDocumentRow),
            paginate: {
              total,
              page,
              per_page: perPage,
              last_page: Math.max(1, Math.ceil(total / perPage)),
            },
          };
        })

        // UPLOAD PDF document (multipart/form-data)
        .post("/upload", async ({ auth, request, set }) => {
          if (!canWriteDocument(auth.user as any)) {
            return be.abort(403, "Anda tidak memiliki izin untuk mengunggah dokumen.");
          }

          const ctx = await buildDocumentAccessContext(auth.user as any);
          let formData: FormData;
          try {
            formData = await request.formData();
          } catch {
            return be.abort(400, "Payload upload harus berupa multipart/form-data.");
          }

          const uploaded = formData.get("file");
          if (!(uploaded instanceof File)) {
            return be.abort(422, "Field 'file' wajib berisi berkas PDF.");
          }

          const rawArrayBuffer = await uploaded.arrayBuffer();
          const fileBuffer = Buffer.from(rawArrayBuffer);
          const customFilename = String(formData.get("original_filename") || "").trim();
          const requestedName = customFilename || uploaded.name || "document.pdf";

          // Validate & write UUID-named file safely to local filesystem
          const stored = storePdfFile({
            filename: requestedName,
            mimeType: uploaded.type || "application/pdf",
            buffer: fileBuffer,
          });

          // Resolve folder_id
          let folderId: string | null = null;
          const rawFolderId = String(formData.get("folder_id") || "").trim();
          if (rawFolderId && rawFolderId !== "trash") {
            folderId = await resolveFolderIdOrSlug(ctx.tenantId, rawFolderId);
          }

          const allowedCategories = new Set([
            "certificate",
            "document",
            "curriculum",
            "administration",
            "archive",
            "general",
          ]);
          const rawCat = String(formData.get("category") || "document").trim();
          const category = allowedCategories.has(rawCat) ? rawCat : "document";

          const tags = parseTagsInput(formData.get("tags"));
          const rawYear = String(formData.get("document_year") || "").trim();
          const parsedYear = rawYear ? Number.parseInt(rawYear, 10) : null;
          const documentYear =
            parsedYear && parsedYear >= 2000 && parsedYear <= 2099
              ? parsedYear
              : null;

          const rawVisibility = String(formData.get("visibility") || "tenant").trim();
          const visibility = ["tenant", "role", "private"].includes(rawVisibility)
            ? rawVisibility
            : "tenant";
          const allowedRoles = parseTagsInput(formData.get("allowed_roles"));
          const allowedUserIds = parseIntArray(formData.get("allowed_user_ids"));

          const autoProcess =
            String(formData.get("auto_process") ?? "true").toLowerCase() !== "false";

          try {
            const { docRow, jobId } = await documentDb.transaction(async (trx) => {
              const [inserted] = await trx("documents")
                .insert({
                  id: stored.documentId,
                  tenant_id: ctx.tenantId,
                  owner_id: ctx.user.id,
                  folder_id: folderId,
                  original_filename: stored.originalFilename,
                  storage_path: stored.storagePath,
                  mime_type: stored.mimeType,
                  file_size: stored.fileSize,
                  checksum: stored.checksum,
                  category,
                  tags: trx.raw("to_jsonb(?::text[])", [tags]),
                  document_year: documentYear,
                  visibility,
                  allowed_roles: trx.raw("to_jsonb(?::text[])", [allowedRoles]),
                  allowed_user_ids: trx.raw("to_jsonb(?::integer[])", [allowedUserIds]),
                  metadata: {},
                  processing_status: "pending",
                })
                .returning("*");

              const newJobId = crypto.randomUUID();
              await trx("document_jobs").insert({
                id: newJobId,
                document_id: stored.documentId,
                job_type: "process_pdf",
                status: "queued",
                attempt_count: 0,
                max_attempts: 3,
                progress_info: { stage: "queued" },
              });

              return { docRow: inserted, jobId: newJobId };
            });

            if (autoProcess) {
              triggerBackgroundWorker();
            }

            set.status = 201;
            return {
              message: "Dokumen PDF berhasil diunggah dan masuk antrean pemrosesan.",
              data: serializeDocumentRow({
                ...docRow,
                owner_name: ctx.user.name || ctx.user.username || "Pengguna",
              }),
              job_id: jobId,
            };
          } catch (err) {
            // Rollback physical file if DB write fails to keep storage & DB consistent
            try {
              deleteStoredPdfFile(stored.storagePath);
            } catch {
              // ignore cleanup failure
            }
            throw err;
          }
        })

        // DETAIL document
        .get("/:id", async ({ auth, params }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents as d")
            .leftJoin("users as u", "u.id", "d.owner_id")
            .leftJoin("document_folders as f", "f.id", "d.folder_id")
            .where("d.id", params.id)
            .select("d.*", "u.name as owner_name", "f.slug as folder_slug")
            .first();

          if (!doc) return be.abort(404, "Dokumen tidak ditemukan.");
          if (!canReadDocumentRecord(doc, ctx)) {
            return be.abort(403, "Anda tidak memiliki hak akses untuk melihat dokumen ini.");
          }

          const [chunkSummary, latestJob] = await Promise.all([
            documentDb("document_chunks")
              .where("document_id", doc.id)
              .count("* as total_chunks")
              .first(),
            documentDb("document_jobs")
              .where("document_id", doc.id)
              .orderBy("created_at", "desc")
              .first(),
          ]);

          return {
            data: {
              ...serializeDocumentRow(doc),
              chunk_count: Number(chunkSummary?.total_chunks || 0),
              file_exists: storedPdfExists(doc.storage_path),
              latest_job: latestJob || null,
            },
          };
        })

        // DOWNLOAD / INLINE PREVIEW original PDF
        .get("/:id/download", async ({ auth, params, query }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents")
            .where("id", params.id)
            .first();

          if (!doc) return be.abort(404, "Dokumen tidak ditemukan.");
          if (!canReadDocumentRecord(doc, ctx)) {
            return be.abort(403, "Anda tidak memiliki hak akses untuk mengunduh dokumen ini.");
          }

          const absPath = resolveSafeStoragePath(doc.storage_path);
          if (!fs.existsSync(absPath)) {
            return be.abort(404, "File fisik dokumen tidak ditemukan di penyimpanan lokal.");
          }

          const inline = query?.inline === "1" || query?.inline === "true";
          const safeDisplayName = sanitizeOriginalFilename(doc.original_filename);
          const encodedName = encodeURIComponent(safeDisplayName);
          const dispositionType = inline ? "inline" : "attachment";
          const fileBuffer = fs.readFileSync(absPath);

          return new Response(fileBuffer, {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Length": String(fileBuffer.byteLength),
              "Content-Disposition": `${dispositionType}; filename="${safeDisplayName.replace(/"/g, "")}"; filename*=UTF-8''${encodedName}`,
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": "private, max-age=60",
            },
          });
        })

        // DELETE document (soft delete to trash, or permanent consistent delete of metadata + chunks + physical file)
        .delete("/:id", async ({ auth, params, query }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents")
            .where("id", params.id)
            .first();

          if (!doc) return be.abort(404, "Dokumen tidak ditemukan.");
          if (!canReadDocumentRecord(doc, ctx)) {
            return be.abort(403, "Anda tidak memiliki hak akses terhadap dokumen ini.");
          }
          if (!canDeleteDocument(auth.user as any, doc.owner_id)) {
            return be.abort(403, "Anda tidak memiliki izin untuk menghapus dokumen ini.");
          }

          const permanent =
            query?.permanent === "true" ||
            query?.permanent === "1" ||
            Boolean(doc.deleted_at);

          if (!permanent) {
            await documentDb("documents")
              .where("id", doc.id)
              .update({
                deleted_at: documentDb.fn.now(),
                updated_at: documentDb.fn.now(),
              });
            return {
              message: "Dokumen dipindahkan ke Tempat Sampah.",
              permanent: false,
            };
          }

          // Permanent delete: ensure DB metadata deletion succeeds BEFORE removing physical file
          const runningJob = await documentDb("document_jobs")
            .where("document_id", doc.id)
            .where("status", "running")
            .first();
          if (runningJob) {
            return be.abort(
              409,
              "Dokumen sedang diproses oleh worker. Tunggu sebentar sebelum menghapus permanen."
            );
          }

          const storagePath = String(doc.storage_path);
          await documentDb.transaction(async (trx) => {
            await trx("document_chunks").where("document_id", doc.id).delete();
            await trx("document_jobs").where("document_id", doc.id).delete();
            await trx("documents").where("id", doc.id).delete();
          });

          // Only unlink physical file AFTER DB transaction committed cleanly
          const fileRemoved = deleteStoredPdfFile(storagePath);

          return {
            message: "Dokumen dan file fisik berhasil dihapus secara permanen.",
            permanent: true,
            file_removed: fileRemoved,
          };
        })

        // RESTORE from Tempat Sampah
        .post("/:id/restore", async ({ auth, params }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents")
            .where("id", params.id)
            .whereNotNull("deleted_at")
            .first();

          if (!doc) return be.abort(404, "Dokumen di Tempat Sampah tidak ditemukan.");
          if (!canDeleteDocument(auth.user as any, doc.owner_id)) {
            return be.abort(403, "Anda tidak memiliki izin untuk memulihkan dokumen ini.");
          }

          await documentDb("documents")
            .where("id", doc.id)
            .update({ deleted_at: null, updated_at: documentDb.fn.now() });

          return { message: "Dokumen berhasil dipulihkan dari Tempat Sampah." };
        })

        // RETRY processing job safely
        .post("/:id/retry", async ({ auth, params, query }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          if (!canWriteDocument(auth.user as any)) {
            return be.abort(403, "Anda tidak memiliki izin untuk memproses ulang dokumen.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents")
            .where("id", params.id)
            .whereNull("deleted_at")
            .first();

          if (!doc) return be.abort(404, "Dokumen tidak ditemukan.");
          if (!canReadDocumentRecord(doc, ctx)) {
            return be.abort(403, "Anda tidak memiliki hak akses terhadap dokumen ini.");
          }
          if (!storedPdfExists(doc.storage_path)) {
            return be.abort(404, "File fisik PDF tidak ditemukan sehingga tidak dapat diproses ulang.");
          }

          const { jobId, created } = await enqueueDocumentJob(doc.id, "retry_pdf");
          const autoProcess =
            String(query?.auto_process ?? "true").toLowerCase() !== "false";
          if (autoProcess) {
            triggerBackgroundWorker();
          }

          return {
            message: created
              ? "Pemrosesan ulang dokumen telah dijadwalkan."
              : "Dokumen sudah berada di antrean atau sedang diproses.",
            job_id: jobId,
            created,
          };
        })

        // LIST processing jobs for a document
        .get("/:id/jobs", async ({ auth, params }) => {
          if (!UUID_REGEX.test(params.id)) {
            return be.abort(400, "Format Document ID tidak valid.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const doc = await documentDb("documents")
            .where("id", params.id)
            .first();

          if (!doc) return be.abort(404, "Dokumen tidak ditemukan.");
          if (!canReadDocumentRecord(doc, ctx)) {
            return be.abort(403, "Anda tidak memiliki hak akses terhadap dokumen ini.");
          }

          const jobs = await documentDb("document_jobs")
            .where("document_id", doc.id)
            .orderBy("created_at", "desc")
            .limit(20);

          return { data: jobs };
        })
  );

export default DocumentController;
