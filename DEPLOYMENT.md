# Panduan Deployment Lokal & Offline — Flourish Document Management

Dokumen ini menjelaskan instalasi, konfigurasi, kebutuhan sumber daya, penyiapan model lokal, dan cara mengoperasikan **Flourish Document Management** secara **100% lokal / self-hosted tanpa koneksi internet** setelah instalasi selesai.

---

## 1. Kebutuhan Sumber Daya (Resource Requirements)

| Komponen | Minimum | Rekomendasi Produksi |
| :--- | :--- | :--- |
| **CPU** | 4 Core (Apple Silicon / x86_64 AVX2) | 8+ Core (Apple Silicon M-series / Xeon / Ryzen) |
| **RAM** | 12 GB | 16–32 GB (Qwen3 8B Q4_K_M ~5.5 GB + Embedding ~0.8 GB + OCR + PG + Next.js) |
| **Storage (Model)** | ~8 GB | 15 GB SSD (Qwen3 8B ~5.2 GB + Qwen3-Embedding-0.6B ~0.64 GB + RapidOCR ONNX ~20 MB) |
| **Storage (PDF)** | Sesuai kuota (default 50 GB) | SSD lokal terbackup di `storage/document/files/` |
| **PostgreSQL** | PostgreSQL 16+ dengan `pgvector` | PostgreSQL 18 dengan `pgvector` 1.0+ |
| **Python** | Python 3.11 / 3.12 | Python 3.12 (virtualenv terisolasi) |
| **Runtime JS/TS** | Bun 1.3+ | Bun 1.3+ |

---

## 2. Setup PostgreSQL & Extension `pgvector`

### A. Instalasi `pgvector`
- **macOS (Homebrew + PostgreSQL 18)**:
  ```bash
  brew install pgvector
  ```
  Jika PostgreSQL yang berjalan adalah installer EDB (`/Library/PostgreSQL/18`), aktifkan path ekstensi PostgreSQL 18:
  ```sql
  ALTER SYSTEM SET extension_control_path = '$system:/opt/homebrew/share/postgresql@18';
  ALTER SYSTEM SET dynamic_library_path = '$libdir:/opt/homebrew/lib/postgresql@18';
  SELECT pg_reload_conf();
  ```
- **Ubuntu / Debian**:
  ```bash
  sudo apt install postgresql-18-pgvector
  ```

### B. Migrasi & Seeder Database `document`
Pastikan PostgreSQL berjalan, lalu jalankan migrasi dan seeder khusus modul `document`:
```bash
bunx --bun knex --knexfile ./app/document/_backend/databases/knexfile.mjs migrate:latest
bunx --bun knex --knexfile ./app/document/_backend/databases/knexfile.mjs seed:run
```
Migrasi secara otomatis:
- Mengaktifkan ekstensi `vector`, `unaccent`, dan `pg_trgm` pada schema `public`.
- Membuat view lintas schema (`users`, `entities`, `roles`, `user_roles`) dari `MATRIX_DB_SCHEMA`.
- Membuat tabel `document_folders`, `documents`, `document_chunks` (dengan `vector(1024)` + HNSW cosine index + GIN `tsvector` FTS index), dan `document_jobs` (dengan partial unique index anti-duplikasi job aktif).

---

## 3. Setup Python PDF (PyMuPDF) & RapidOCR (ONNX Runtime)

```bash
python3 -m venv app/document/_backend/python/.venv
app/document/_backend/python/.venv/bin/pip install --upgrade pip
app/document/_backend/python/.venv/bin/pip install -r app/document/_backend/python/requirements.txt
```

### Verifikasi & Caching Model ONNX Lokal
Jalankan health check satu kali saat setup agar RapidOCR memuat model ONNX (yang sudah dibundel di dalam paket `rapidocr-onnxruntime` untuk karakter Latin, angka, dan teks bahasa Indonesia):
```bash
app/document/_backend/python/.venv/bin/python3 app/document/_backend/python/pdf_processor.py --health
```
Output yang diharapkan:
```json
{"ok": true, "pymupdf_version": "PyMuPDF ...", "rapidocr": "ready"}
```
Jika ingin memakai model ONNX kustom secara eksplisit, tempatkan `det.onnx`, `rec.onnx`, dan `cls.onnx` di `app/document/_backend/python/models/` (atau arahkan `DOCUMENT_OCR_MODEL_DIR`).

---

## 4. Menyiapkan Model AI Lokal (Qwen3 8B + Qwen3-Embedding-0.6B)

Sistem mendukung **dua mode runtime lokal** yang keduanya berbasis mesin inferensi **GGUF / llama.cpp** tanpa memanggil cloud API mana pun:

### Opsi A: Ollama (Default — menggunakan runner `ggml / llama.cpp`)
1. Pasang Ollama lokal dan unduh kedua model saat masih terhubung internet:
   ```bash
   ollama pull qwen3:8b
   ollama pull qwen3-embedding:0.6b
   ```
2. Verifikasi kedua model terpasang secara lokal:
   ```bash
   ollama list
   ```
3. Uji kompatibilitas dimensi embedding (`qwen3-embedding:0.6b` menghasilkan **1024 dimensi**):
   ```bash
   curl -s http://127.0.0.1:11434/api/embed \
     -d '{"model":"qwen3-embedding:0.6b","input":["tes embedding lokal"]}' | jq '.embeddings[0] | length'
   # Output: 1024
   ```

### Opsi B: Native `llama.cpp` (`llama-server`)
Jika menjalankan `llama-server` secara langsung tanpa Ollama:
1. Unduh file GGUF ke direktori lokal (misal `./models/`):
   - `Qwen3-8B-Q4_K_M.gguf`
   - `Qwen3-Embedding-0.6B-Q8_0.gguf`
2. Jalankan dua instance `llama-server` lokal:
   ```bash
   # Server LLM (port 8081)
   llama-server \
     -m ./models/Qwen3-8B-Q4_K_M.gguf \
     --host 127.0.0.1 --port 8081 \
     -c 8192 --threads 6

   # Server Embedding (port 8082) — WAJIB --embeddings --pooling last untuk Qwen3-Embedding!
   llama-server \
     -m ./models/Qwen3-Embedding-0.6B-Q8_0.gguf \
     --host 127.0.0.1 --port 8082 \
     --embeddings --pooling last --ubatch-size 2048 --threads 4
   ```
   > **Catatan Kompatibilitas GGUF Embedding pada `llama.cpp`**: Model `Qwen3-Embedding-0.6B` menggunakan **last-token pooling**. Tanpa flag `--pooling last` pada `llama-server`, vektor embedding tidak akan akurat atau ditolak. Adapter `app/document/_backend/services/localAiRuntime.ts` mendukung baik endpoint `/v1/embeddings` maupun fallback `/embedding` native `llama.cpp`, memvalidasi dimensi (1024) dan NaN, serta menormalisasi vektor L2 secara otomatis.
3. Set variabel environment:
   ```env
   DOCUMENT_AI_PROVIDER=llamacpp
   DOCUMENT_LLM_BASE_URL=http://127.0.0.1:8081
   DOCUMENT_LLM_MODEL=Qwen3-8B-Q4_K_M.gguf
   DOCUMENT_EMBEDDING_BASE_URL=http://127.0.0.1:8082
   DOCUMENT_EMBEDDING_MODEL=Qwen3-Embedding-0.6B-Q8_0.gguf
   ```

---

## 5. Konfigurasi Worker & Penyimpanan Lokal

- **Direktori Penyimpanan File Asli**: `storage/document/files/YYYY/MM/<uuid>.pdf` (otomatis dibuat; nama file pengguna tidak pernah dipakai di filesystem untuk mencegah path traversal & konflik).
- **Mode Worker Tertanam (Default)**: Otomatis berjalan di dalam backend Elysia dengan concurrency `DOCUMENT_WORKER_CONCURRENCY=2` menggunakan antrean PostgreSQL (`FOR UPDATE SKIP LOCKED`).
- **Mode Worker Terpisah (Rekomendasi Beban Tinggi)**:
  1. Set `DOCUMENT_DISABLE_EMBEDDED_WORKER=true` pada server web.
  2. Jalankan worker sebagai proses/daemon terpisah:
     ```bash
     bun run app/document/_backend/worker-cli.ts
     ```

---

## 6. Health Check & Monitoring

Akses endpoint:
```bash
curl -s http://127.0.0.1:3000/document/api/health | jq .
```
Endpoint memeriksa secara menyeluruh:
1. Koneksi PostgreSQL + ekstensi `pgvector` aktif.
2. Direktori penyimpanan lokal dapat ditulis (`storage/document/files`).
3. Python venv + `PyMuPDF` + `RapidOCR` siap.
4. Model lokal LLM (`qwen3:8b`) dan Embedding (`qwen3-embedding:0.6b`, dimensi `1024`) siap.
5. Statistik antrean worker (`queued`, `running`, `completed`, `failed`).

---

## 7. Menjalankan Sistem 100% Tanpa Internet (Air-Gapped / Offline)

Setelah langkah 2–4 selesai:
1. Putuskan koneksi internet atau jalankan di jaringan lokal sekolah (LAN/localhost).
2. Pastikan service PostgreSQL dan Ollama (`ollama serve`) atau `llama-server` aktif di localhost.
3. Jalankan aplikasi Flourish (`bun run dev` atau `bun run start`).
4. Tidak ada panggilan jaringan eksternal:
   - `localAiRuntime.ts` secara aktif memblokir host AI non-lokal (`DOCUMENT_ALLOW_NONLOCAL_AI_HOST=false`).
   - `pdfPipeline.ts` mengeksekusi Python dengan `HF_HUB_OFFLINE=1` dan model ONNX yang sudah dibundel lokal.
   - Tidak ada fallback ke OpenAI/Gemini/Claude/OCR cloud.

---

## 8. Menjalankan Pengujian Otomatis (E2E)

```bash
bun test app/document/_tests/backend.e2e.test.ts
```
Suite pengujian membangkitkan sampel PDF lokal (digital, scan image-only, mixed digital+scan, dokumen rahasia private, dan dokumen uji prompt-injection) serta memverifikasi seluruh pipeline dari upload sampai jawaban RAG Qwen3 + sitasi sumber.
