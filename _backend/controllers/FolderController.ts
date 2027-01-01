import crypto from "node:crypto";
import { Elysia } from "elysia";
import be from "@/externals/utils/be";
import general from "@/externals/utils/general";
import { LoadAuth } from "@/internals/utils/elysia";
import { getDocumentConfig } from "../config";
import { documentDb } from "../databases/db";
import {
  applyDocumentAccessFilter,
  buildDocumentAccessContext,
  canAccessDocumentModule,
  canDeleteDocument,
  canWriteDocument,
} from "../services/accessControl";

interface FolderRow {
  id: string;
  slug: string | null;
  tenant_id: number;
  parent_id: string | null;
  owner_id: number | null;
  name: string;
  color: string;
  visibility: string;
  updated_at: string;
}

interface FolderTreeNode {
  id: string;
  slug: string | null;
  name: string;
  parentId: string | null;
  color: string;
  itemCount: number;
  sizeBytes: number;
  sizeFormatted: string;
  updatedAt: string;
  children: FolderTreeNode[];
}

function buildFolderTree(
  rows: FolderRow[],
  statsByFolder: Map<string, { count: number; bytes: number }>
): FolderTreeNode[] {
  const map = new Map<string, FolderTreeNode>();
  for (const r of rows) {
    const stat = statsByFolder.get(r.id) ?? { count: 0, bytes: 0 };
    map.set(r.id, {
      id: r.id,
      slug: r.slug,
      name: r.name,
      parentId: r.parent_id,
      color: r.color || "#0284c7",
      itemCount: stat.count,
      sizeBytes: stat.bytes,
      sizeFormatted: general.formatFileSize(stat.bytes),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString().slice(0, 10) : "",
      children: [],
    });
  }

  const roots: FolderTreeNode[] = [];
  for (const node of map.values()) {
    if (node.parentId && map.has(node.parentId)) {
      map.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Roll up counts & sizes from children to parent folders
  const rollUp = (node: FolderTreeNode): { count: number; bytes: number } => {
    let totalCount = node.itemCount;
    let totalBytes = node.sizeBytes;
    for (const child of node.children) {
      const childTotals = rollUp(child);
      totalCount += childTotals.count;
      totalBytes += childTotals.bytes;
    }
    node.itemCount = totalCount;
    node.sizeBytes = totalBytes;
    node.sizeFormatted = general.formatFileSize(totalBytes);
    return { count: totalCount, bytes: totalBytes };
  };

  for (const root of roots) {
    rollUp(root);
  }

  return roots;
}

const FolderController = new Elysia({ prefix: "/folders" })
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
        .get("/", async ({ auth }) => {
          const cfg = getDocumentConfig();
          const ctx = await buildDocumentAccessContext(auth.user as any);

          const folders = (await documentDb("document_folders")
            .where("tenant_id", ctx.tenantId)
            .whereNull("deleted_at")
            .orderBy("created_at", "asc")) as FolderRow[];

          // Aggregate accessible active documents per folder
          const aggQb = documentDb("documents")
            .whereNull("deleted_at")
            .select("folder_id")
            .count("* as cnt")
            .sum("file_size as bytes")
            .groupBy("folder_id");
          applyDocumentAccessFilter(aggQb, ctx, "documents");
          const aggRows = await aggQb;

          const statsByFolder = new Map<string, { count: number; bytes: number }>();
          let totalUsedBytes = 0;
          let totalFiles = 0;

          for (const row of aggRows) {
            const cnt = Number(row.cnt || 0);
            const bytes = Number(row.bytes || 0);
            totalUsedBytes += bytes;
            totalFiles += cnt;
            if (row.folder_id) {
              statsByFolder.set(String(row.folder_id), { count: cnt, bytes });
            }
          }

          const trashQb = documentDb("documents")
            .whereNotNull("deleted_at")
            .count("* as cnt")
            .sum("file_size as bytes");
          applyDocumentAccessFilter(trashQb, ctx, "documents");
          const trashRow = await trashQb.first();
          const trashCount = Number(trashRow?.cnt || 0);
          const trashBytes = Number(trashRow?.bytes || 0);
          totalUsedBytes += trashBytes;

          const tree = buildFolderTree(folders, statsByFolder);
          const usedPercent = Math.min(
            100,
            Number(((totalUsedBytes / cfg.storageQuotaBytes) * 100).toFixed(2))
          );

          return {
            data: tree,
            flat: folders.map((f) => ({
              id: f.id,
              slug: f.slug,
              name: f.name,
              parentId: f.parent_id,
              color: f.color,
            })),
            storage: {
              totalFiles,
              trashCount,
              usedBytes: totalUsedBytes,
              quotaBytes: cfg.storageQuotaBytes,
              usedPercent,
              usedFormatted: general.formatFileSize(totalUsedBytes),
              quotaFormatted: general.formatFileSize(cfg.storageQuotaBytes),
            },
          };
        })
        .post("/", async ({ auth, body, set }) => {
          if (!canWriteDocument(auth.user as any)) {
            return be.abort(403, "Anda tidak memiliki izin untuk membuat folder.");
          }
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const payload = (body ?? {}) as Record<string, any>;
          const name = String(payload.name || "").trim();
          if (!name || name.length > 200) {
            return be.abort(422, "Nama folder wajib diisi (maks 200 karakter).");
          }

          let parentId: string | null = payload.parent_id
            ? String(payload.parent_id).trim()
            : null;
          if (parentId) {
            const parent = await documentDb("document_folders")
              .where("tenant_id", ctx.tenantId)
              .whereNull("deleted_at")
              .andWhere((qb) => qb.where("id", parentId!).orWhere("slug", parentId!))
              .first();
            if (!parent) {
              return be.abort(404, "Folder induk tidak ditemukan.");
            }
            parentId = parent.id;
          } else {
            const root = await documentDb("document_folders")
              .where("tenant_id", ctx.tenantId)
              .where("slug", "f-root")
              .whereNull("deleted_at")
              .first();
            parentId = root?.id ?? null;
          }

          const color = /^#[0-9a-fA-F]{3,8}$/.test(String(payload.color || ""))
            ? String(payload.color)
            : "#0284c7";

          const id = crypto.randomUUID();
          const [created] = await documentDb("document_folders")
            .insert({
              id,
              tenant_id: ctx.tenantId,
              parent_id: parentId,
              owner_id: ctx.user.id,
              name,
              color,
              visibility: "tenant",
              allowed_roles: documentDb.raw("'[]'::jsonb"),
            })
            .returning("*");

          set.status = 201;
          return {
            message: "Folder berhasil dibuat.",
            data: {
              id: created.id,
              slug: created.slug,
              name: created.name,
              parentId: created.parent_id,
              color: created.color,
              itemCount: 0,
              sizeBytes: 0,
              sizeFormatted: "0 Bytes",
              updatedAt: new Date(created.updated_at).toISOString().slice(0, 10),
              children: [],
            },
          };
        })
        .delete("/:id", async ({ auth, params }) => {
          const ctx = await buildDocumentAccessContext(auth.user as any);
          const folder = await documentDb("document_folders")
            .where("tenant_id", ctx.tenantId)
            .where("id", params.id)
            .whereNull("deleted_at")
            .first();

          if (!folder) return be.abort(404, "Folder tidak ditemukan.");
          if (folder.slug === "f-root") {
            return be.abort(400, "Folder root tidak dapat dihapus.");
          }
          if (!canDeleteDocument(auth.user as any, folder.owner_id ?? undefined)) {
            return be.abort(403, "Anda tidak memiliki izin untuk menghapus folder ini.");
          }

          await documentDb("document_folders")
            .where("id", folder.id)
            .update({ deleted_at: documentDb.fn.now(), updated_at: documentDb.fn.now() });

          return { message: "Folder berhasil dihapus." };
        })
  );

export default FolderController;
