import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import be from "@/externals/utils/be";
import { getDocumentConfig } from "../config";

const PDF_MAGIC_HEADER = Buffer.from("%PDF-", "ascii");

export interface StoredPdfFile {
  documentId: string;
  originalFilename: string;
  storagePath: string; // relative path inside storageRoot, e.g. 2026/12/<uuid>.pdf
  absolutePath: string;
  mimeType: string;
  fileSize: number;
  checksum: string;
}

/**
 * Sanitizes original filename for metadata display / Content-Disposition only.
 * Never used for physical filesystem storage paths.
 */
export function sanitizeOriginalFilename(rawName: string | undefined): string {
  const base = path.basename(String(rawName || "document.pdf"))
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  if (!base || base === "." || base === "..") {
    return "document.pdf";
  }

  const truncated = base.slice(0, 220);
  return truncated.toLowerCase().endsWith(".pdf")
    ? truncated
    : `${truncated}.pdf`;
}

/**
 * Checks PDF magic bytes (%PDF-) within the first 1024 bytes (per PDF spec).
 */
export function hasValidPdfSignature(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 5) return false;
  const head = buffer.subarray(0, Math.min(buffer.length, 1024));
  return head.indexOf(PDF_MAGIC_HEADER) !== -1;
}

/**
 * Validates uploaded PDF file MIME type, extension, magic bytes, and configured max size.
 */
export function validateUploadedPdf(input: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}): void {
  const cfg = getDocumentConfig();

  if (!input.buffer || input.buffer.length === 0) {
    be.abort(422, "File PDF kosong atau tidak valid.");
  }

  if (input.buffer.length > cfg.maxFileSizeBytes) {
    const maxMb = Math.round(cfg.maxFileSizeBytes / (1024 * 1024));
    be.abort(413, `Ukuran file melebihi batas maksimum ${maxMb} MB.`);
  }

  const normalizedMime = (input.mimeType || "").toLowerCase().split(";")[0].trim();
  const allowedMimes = new Set([
    "application/pdf",
    "application/x-pdf",
    "application/octet-stream",
    "",
  ]);
  if (!allowedMimes.has(normalizedMime)) {
    be.abort(
      422,
      `Tipe file '${normalizedMime}' tidak didukung. Saat ini sistem hanya menerima dokumen PDF.`
    );
  }

  const ext = path.extname(input.filename || "").toLowerCase();
  if (ext && ext !== ".pdf") {
    be.abort(
      422,
      `Ekstensi file '${ext}' tidak didukung. Saat ini sistem hanya menerima dokumen PDF (.pdf).`
    );
  }

  if (!hasValidPdfSignature(input.buffer)) {
    be.abort(
      422,
      "Signature file tidak valid. Pastikan file benar-benar dokumen PDF asli (%PDF-)."
    );
  }
}

/**
 * Resolves a stored relative path strictly inside storageRoot (anti path-traversal).
 */
export function resolveSafeStoragePath(relativeStoragePath: string): string {
  const cfg = getDocumentConfig();
  const root = path.resolve(cfg.storageRoot);

  if (
    !relativeStoragePath ||
    relativeStoragePath.includes("\0") ||
    path.isAbsolute(relativeStoragePath)
  ) {
    be.abort(400, "Path penyimpanan dokumen tidak valid.");
  }

  const normalizedRel = relativeStoragePath.replace(/\\/g, "/");
  if (normalizedRel.split("/").some((seg) => seg === ".." || seg === ".")) {
    be.abort(400, "Terdeteksi percobaan path traversal pada path dokumen.");
  }

  const resolved = path.resolve(root, normalizedRel);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    be.abort(400, "Path dokumen berada di luar direktori penyimpanan yang diizinkan.");
  }

  return resolved;
}

/**
 * Stores validated PDF bytes using a generated UUID filename (never using user-supplied filename on disk).
 */
export function storePdfFile(input: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  documentId?: string;
}): StoredPdfFile {
  validateUploadedPdf(input);

  const documentId = input.documentId || crypto.randomUUID();
  const originalFilename = sanitizeOriginalFilename(input.filename);
  const checksum = crypto.createHash("sha256").update(input.buffer).digest("hex");

  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const storagePath = `${yyyy}/${mm}/${documentId}.pdf`;
  const absolutePath = resolveSafeStoragePath(storagePath);

  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, input.buffer, { flag: "wx" });

  return {
    documentId,
    originalFilename,
    storagePath,
    absolutePath,
    mimeType: "application/pdf",
    fileSize: input.buffer.length,
    checksum,
  };
}

/**
 * Safely deletes a physical file inside storageRoot if it exists.
 */
export function deleteStoredPdfFile(relativeStoragePath: string): boolean {
  const absolutePath = resolveSafeStoragePath(relativeStoragePath);
  if (!fs.existsSync(absolutePath)) return false;
  fs.unlinkSync(absolutePath);
  return true;
}

export function storedPdfExists(relativeStoragePath: string): boolean {
  try {
    const absolutePath = resolveSafeStoragePath(relativeStoragePath);
    return fs.existsSync(absolutePath);
  } catch {
    return false;
  }
}
