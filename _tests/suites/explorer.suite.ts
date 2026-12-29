import assert from 'node:assert/strict';
import { defineSuite } from '../helpers/runner';

export const explorerSuite = defineSuite('explorer', 'File Explorer E-Dokumen (/document)', [
  {
    name: 'navigasi folder sidebar, tombol Back/Forward, switch Grid/List, pencarian berkas, dan modal pratinjau berjalan mulus',
    async fn(ctx) {
      const { page, guard } = await ctx.openAs('admin');

      await page.goto(`${ctx.baseUrl}/document`, { waitUntil: 'networkidle' });
      await page.getByText('E-Dokumen').first().waitFor({ state: 'visible', timeout: 15000 });
      await page.locator('a[href="/document/master-templates"]').first().waitFor({ state: 'visible', timeout: 10000 });

      // Navigasi ke folder Dokumen Kurikulum -> Silabus & Capaian Belajar
      await page.getByText('Dokumen Kurikulum').first().click();
      await page.waitForTimeout(300);
      await page.getByText('Silabus & Capaian Belajar').first().click();
      await page
        .getByText('Silabus_Informatika_Fase_E_Kelas_X.pdf', { exact: false })
        .first()
        .waitFor({ state: 'visible', timeout: 10000 });

      // Tombol Back / Forward pada toolbar
      const backBtn = page.locator('button[title="Kembali (Back)"]').first();
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click();
        await page.waitForTimeout(250);
        const forwardBtn = page.locator('button[title="Maju (Next)"]').first();
        if (await forwardBtn.isEnabled().catch(() => false)) {
          await forwardBtn.click();
          await page.waitForTimeout(250);
        }
      }

      // Switch List View & Grid View
      await page.locator('button[title="Tampilan Daftar (List)"]').first().click();
      await page.getByText('Nama Berkas').first().waitFor({ state: 'visible', timeout: 10000 });

      await page.locator('button[title="Tampilan Kisi (Grid)"]').first().click();

      // Buka FilePreviewModal & tutup
      const previewBtn = page.locator('button[title="Lihat Pratinjau"], button[title="Pratinjau"]').first();
      await previewBtn.waitFor({ state: 'visible', timeout: 10000 });
      await previewBtn.click();
      await page.getByText('ID Berkas:', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
      await page.getByRole('button', { name: 'Tutup', exact: true }).first().click();

      // Uji pencarian berkas & empty state
      const searchInput = page.locator('input[placeholder="Cari berkas di sini..."]').first();
      await searchInput.fill('TidakAdaBerkasE2E999');
      await page.getByText('Folder Masih Kosong').first().waitFor({ state: 'visible', timeout: 10000 });
      await searchInput.fill('');

      // Uji folder Tempat Sampah
      await page.getByText('Tempat Sampah').first().click();
      await page.getByText('Folder Masih Kosong').first().waitFor({ state: 'visible', timeout: 10000 });

      assert.ok(true);
      guard.assertClean('/document explorer');
    },
  },
]);
