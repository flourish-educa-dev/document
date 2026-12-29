import assert from 'node:assert/strict';
import { defineSuite } from '../helpers/runner';

const STORAGE_KEY = 'flourish_document_master_templates_v3';

export const editorSuite = defineSuite(
  'editor',
  'Studio Editor Master Template (/document/master-templates/editor)',
  [
    {
      name: 'buat template baru, tambah tag, ubah ukuran kertas & rotasi, simpan ke localStorage, verifikasi reload, lalu hapus',
      async fn(ctx) {
        const { page, guard } = await ctx.openAs('admin');
        const uniqueTitle = `E2E Template Sertifikat ${Date.now()}`;

        try {
          await page.goto(`${ctx.baseUrl}/document/master-templates/editor`, { waitUntil: 'networkidle' });
          await page.getByText('Form Template Dokumen').first().waitFor({ state: 'visible', timeout: 15000 });

          // Awalnya tombol Simpan Template nonaktif sebelum ada perubahan (isDirty = false)
          const saveBtn = page.locator('button:has-text("Simpan Template")').first();
          await saveBtn.waitFor({ state: 'visible', timeout: 10000 });
          assert.equal(await saveBtn.isDisabled(), true, 'Tombol Simpan Template harus disabled sebelum diubah');

          // Edit nama template inline
          const titleDisplay = page.locator('div[title="Klik untuk mengubah nama template"]').first();
          await titleDisplay.click();
          const titleInput = page.locator('input[placeholder="Nama template dokumen..."]').first();
          await titleInput.waitFor({ state: 'visible', timeout: 5000 });
          await titleInput.fill(uniqueTitle);
          await titleInput.press('Enter');

          // Ubah ukuran kertas, rotasi 90°, dan tambah tag
          await page.locator('select[title="Pilih Ukuran Kertas Dokumen"]').selectOption('F4');
          await page.locator('button[title^="Putar Lembar Dokumen 90"]').first().click();
          await page.locator('button:has-text("Tambah Tag")').first().click();

          await page.getByText('Properti Tag').first().waitFor({ state: 'visible', timeout: 10000 });

          // Simpan Template
          assert.equal(await saveBtn.isDisabled(), false, 'Tombol Simpan Template harus aktif setelah diubah');
          await saveBtn.click();
          await page.waitForTimeout(500);

          // Kembali ke daftar katalog dan verifikasi bertahan setelah reload
          await page.goto(`${ctx.baseUrl}/document/master-templates`, { waitUntil: 'networkidle' });
          await page.getByText(uniqueTitle).first().waitFor({ state: 'visible', timeout: 15000 });

          await page.reload({ waitUntil: 'networkidle' });
          await page.getByText(uniqueTitle).first().waitFor({ state: 'visible', timeout: 15000 });

          // Hapus template kustom melalui opsi 3 titik -> hapus -> YA
          const targetCard = page.locator('div', { hasText: uniqueTitle }).filter({
            has: page.locator('span[title="Opsi Template"]'),
          }).last();
          await targetCard.locator('span[title="Opsi Template"]').first().click();
          await page.getByText('hapus', { exact: true }).first().click();
          await page.getByText('YA', { exact: true }).click();
          await page.waitForTimeout(400);

          await page.reload({ waitUntil: 'networkidle' });
          assert.equal(
            await page.getByText(uniqueTitle).count(),
            0,
            'Template kustom yang dihapus tidak boleh muncul lagi setelah reload'
          );

          guard.assertClean('/document/master-templates/editor CRUD');
        } finally {
          // Pastikan localStorage bersih dari template uji
          await page
            .evaluate(
              ({ key, title }) => {
                const raw = localStorage.getItem(key);
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                  const cleaned = parsed.filter((t: any) => t?.title !== title);
                  localStorage.setItem(key, JSON.stringify(cleaned));
                }
              },
              { key: STORAGE_KEY, title: uniqueTitle }
            )
            .catch(() => {});
        }
      },
    },
  ]
);
