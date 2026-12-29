import assert from 'node:assert/strict';
import { defineSuite } from '../helpers/runner';

const FORBIDDEN_TEXT = 'Anda tidak memiliki hak akses untuk fitur ini, gunakan akun atau role lain!';

export const rbacSuite = defineSuite('rbac', 'Hak Akses RBAC E-Dokumen (Tamu, Guru & Siswa)', [
  {
    name: 'tamu tanpa login dialihkan ke /login saat membuka /document',
    async fn(ctx) {
      const { page, guard } = await ctx.openGuest();

      await page.goto(`${ctx.baseUrl}/document`, { waitUntil: 'networkidle' });
      await page.waitForURL((url) => url.pathname.includes('/login'), { timeout: 15000 });

      guard.assertClean('guest /document');
    },
  },
  {
    name: 'guru & siswa ditolak (403) pada seluruh halaman /document/*',
    async fn(ctx) {
      for (const role of ['teacher', 'student'] as const) {
        const { page, guard, close } = await ctx.openAs(role);
        try {
          for (const path of ['/document', '/document/master-templates', '/document/master-templates/editor']) {
            await page.goto(`${ctx.baseUrl}${path}`, { waitUntil: 'networkidle' });
            await page.getByText(FORBIDDEN_TEXT).waitFor({ state: 'visible', timeout: 15000 });
            assert.equal(
              await page.getByText('Tambah Master').count(),
              0,
              `${role} tidak boleh melihat tombol manajemen pada ${path}`
            );
          }
          guard.assertClean(`${role} /document 403`);
        } finally {
          await close();
        }
      }
    },
  },
]);
