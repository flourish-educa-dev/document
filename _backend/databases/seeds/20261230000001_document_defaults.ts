import crypto from "node:crypto";
import type { Knex } from "knex";

const DEFAULT_FOLDERS = [
  {
    slug: "f-root",
    parentSlug: null,
    name: "Semua Berkas",
    color: "#0284c7",
  },
  {
    slug: "f-kurikulum",
    parentSlug: "f-root",
    name: "Dokumen Kurikulum",
    color: "#4f46e5",
  },
  {
    slug: "f-silabus",
    parentSlug: "f-kurikulum",
    name: "Silabus & Capaian Belajar",
    color: "#6366f1",
  },
  {
    slug: "f-kalender",
    parentSlug: "f-kurikulum",
    name: "Kalender Pendidikan & Jadwal",
    color: "#818cf8",
  },
  {
    slug: "f-kesiswaan",
    parentSlug: "f-root",
    name: "Kesiswaan & Sertifikat",
    color: "#059669",
  },
  {
    slug: "f-sertifikat-lomba",
    parentSlug: "f-kesiswaan",
    name: "Sertifikat Prestasi & Lomba",
    color: "#10b981",
  },
  {
    slug: "f-kelulusan",
    parentSlug: "f-kesiswaan",
    name: "Berkas Kelulusan & Ijazah",
    color: "#34d399",
  },
  {
    slug: "f-administrasi",
    parentSlug: "f-root",
    name: "Administrasi & SK Sekolah",
    color: "#d97706",
  },
  {
    slug: "f-arsip-nilai",
    parentSlug: "f-root",
    name: "Arsip Nilai & Transkrip",
    color: "#e11d48",
  },
];

const DOCUMENT_ROLES = [
  {
    name: "Admin",
    code: "document|admin",
    is_system: true,
    permissions: {
      _app: "document",
      "document@app-access": ["allow"],
      "document@files": ["read", "create", "update", "delete"],
      "document@folders": ["read", "create", "update", "delete"],
      "document@search": ["read"],
      "document@chat": ["read"],
    },
  },
  {
    name: "Guru",
    code: "document|guru",
    is_system: false,
    permissions: {
      _app: "document",
      "document@app-access": ["allow"],
      "document@files": ["read", "create"],
      "document@folders": ["read"],
      "document@search": ["read"],
      "document@chat": ["read"],
    },
  },
  {
    name: "Siswa",
    code: "document|siswa",
    is_system: false,
    permissions: {
      _app: "document",
      "document@app-access": ["allow"],
      "document@files": ["read"],
      "document@search": ["read"],
      "document@chat": ["read"],
    },
  },
];

export async function seed(knex: Knex): Promise<void> {
  const matrixSchema = process.env.MATRIX_DB_SCHEMA || "matrix";

  // Ambil entity aktif pertama sebagai tenant_id
  const activeEntity = await knex
    .from(`${matrixSchema}.entities`)
    .whereNull("deleted_at")
    .orderBy("id", "asc")
    .first();

  const tenantId = Number(activeEntity?.id ?? 1);

  // Seed default folder tree secara idempoten
  const slugToId = new Map<string, string>();
  const existingFolders = await knex("document_folders")
    .where("tenant_id", tenantId)
    .whereNull("deleted_at");

  for (const row of existingFolders) {
    if (row.slug) slugToId.set(row.slug, row.id);
  }

  for (const def of DEFAULT_FOLDERS) {
    if (slugToId.has(def.slug)) continue;
    const id = crypto.randomUUID();
    const parentId = def.parentSlug ? (slugToId.get(def.parentSlug) ?? null) : null;
    await knex("document_folders").insert({
      id,
      slug: def.slug,
      tenant_id: tenantId,
      parent_id: parentId,
      owner_id: null,
      name: def.name,
      color: def.color,
      visibility: "tenant",
      allowed_roles: knex.raw("'[]'::jsonb"),
    });
    slugToId.set(def.slug, id);
  }

  // Seed default RBAC roles untuk sub-app document di matrix.roles (idempoten)
  for (const roleDef of DOCUMENT_ROLES) {
    const existing = await knex
      .from(`${matrixSchema}.roles`)
      .where("code", roleDef.code)
      .first();
    if (!existing) {
      await knex.from(`${matrixSchema}.roles`).insert(roleDef);
    }
  }
}
