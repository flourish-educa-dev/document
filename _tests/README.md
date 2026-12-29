# Automation Testing — Sub App E-Dokumen (Playwright)

Suite end-to-end (E2E) automation testing berbasis **Playwright** (`playwright` bawaan proyek) untuk seluruh alur antarmuka sub-aplikasi `app/document/`.

## Prasyarat
1. Server dev lokal berjalan di `http://localhost:3000` (`bun run dev`).
2. Seeder user Matrix sudah dijalankan (`admin@00000001`, `guru@1000000101`, `0083502001`, password `password`).
3. Modul `app/document/` saat ini berbasis Frontend-First (mock state & `localStorage`), sehingga tidak memerlukan migrasi database tambahan.
4. Browser Chromium Playwright atau Google Chrome lokal tersedia.

## Cara Menjalankan

```bash
# Jalankan seluruh suite document (headless)
bun app/document/_tests/run.ts

# Jalankan sambil melihat browser berjalan (headed)
bun app/document/_tests/run.ts --headed

# Jalankan 1 suite tertentu (explorer | templates | editor | rbac)
bun app/document/_tests/run.ts --suite=editor

# Filter berdasarkan nama skenario tertentu
bun app/document/_tests/run.ts --filter=403

# Arahkan ke URL lain atau perlambat interaksi (ms)
bun app/document/_tests/run.ts --base-url=http://localhost:3000 --headed --slow-mo=200
```

## Struktur Berkas

```text
app/document/_tests/
├── .gitignore                # Mengabaikan folder .artifacts/
├── README.md                 # Dokumentasi penggunaan suite
├── run.ts                    # Entry point CLI runner
├── helpers/
│   ├── auth.ts               # Session pool login per role (admin, teacher, student) + guest
│   ├── browser.ts            # Launcher Playwright, error guard & failure screenshot
│   └── runner.ts             # Test suite runner dengan timing, filter & exit code
└── suites/
    ├── explorer.suite.ts     # /document (navigasi folder, Back/Forward, Grid/List, search, preview modal)
    ├── templates.suite.ts    # /document/master-templates (katalog, pencarian, modal Pratinjau & Cetak)
    ├── editor.suite.ts       # /document/master-templates/editor (buat template, tambah tag, simpan & hapus)
    └── rbac.suite.ts         # Redirect tamu ke /login serta proteksi 403 untuk Guru & Siswa
```

## Mekanisme Proteksi & Kebersihan Data
- **Automatic Runtime & HTTP 5xx Guard**: Memantau `pageerror`, `console.error`, dan respons HTTP `>= 500` pada `/document/*`.
- **Failure Screenshot**: Screenshot kegagalan disimpan ke `app/document/_tests/.artifacts/`.
- **Idempotent / Auto-Cleanup**: Template kustom yang dibuat selama test otomatis dihapus melalui UI dan dibersihkan dari `localStorage` pada blok `finally`.

## Konfigurasi Environment Opsional
- `BASE_URL` (default: `http://localhost:3000`)
- `HEADED` (`1` atau `true`)
- `SLOW_MO` (milidetik, default: `0`)
- `TEST_ADMIN_USER`, `TEST_ADMIN_PASSWORD`
- `TEST_TEACHER_USER`, `TEST_TEACHER_PASSWORD`
- `TEST_STUDENT_USER`, `TEST_STUDENT_PASSWORD`
