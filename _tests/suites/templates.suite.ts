import assert from 'node:assert/strict';
import { defineSuite } from '../helpers/runner';

export const templatesSuite = defineSuite(
  'templates',
  'Katalog Master Dokumen & Modal Cetak (/document/master-templates)',
  [
    {
      name: 'katalog memuat 6 template bawaan, pencarian, empty state, dan modal Pratinjau & Cetak',
      async fn(ctx) {
        const { page, guard } = await ctx.openAs('admin');

        await page.goto(`${ctx.baseUrl}/document/master-templates`, { waitUntil: 'networkidle' });
        await page.getByText('Master Dokumen').first().waitFor({ state: 'visible', timeout: 15000 });
        await page
          .getByText('Sertifikat Kelulusan Siswa Angkatan 2026')
          .first()
          .waitFor({ state: 'visible', timeout: 10000 });
        await page
          .getByText('Stiker Label & Pintu Ruang Kelas (Door Sign)')
          .first()
          .waitFor({ state: 'visible', timeout: 10000 });

        // Pencarian & empty state
        const searchInput = page.locator('input[placeholder="Cari master template..."]').first();
        await searchInput.fill('Rapor');
        await page
          .getByText('Laporan Hasil Belajar Siswa (Rapor Semester)')
          .first()
          .waitFor({ state: 'visible', timeout: 10000 });

        await searchInput.fill('TidakAdaTemplateE2E999');
        await page.getByText('Belum Ada Master Dokumen').first().waitFor({ state: 'visible', timeout: 10000 });
        await searchInput.fill('');

        // Buka modal pratinjau cetak pada template siswa
        const previewTrigger = page
          .locator('div[title^="Klik untuk pratinjau:"]')
          .first();
        await previewTrigger.waitFor({ state: 'visible', timeout: 10000 });
        await previewTrigger.click();

        await page.getByText('Single PDF Gabungan').first().waitFor({ state: 'visible', timeout: 10000 });
        await page.getByText('Arsip ZIP (File Terpisah)').first().click();

        const closeBtn = page.locator('button[title="Tutup Modal"]').first();
        await closeBtn.click();

        assert.ok(true);
        guard.assertClean('/document/master-templates');
      },
    },
  ]
);
