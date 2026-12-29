import type { Browser, BrowserContext, Page } from 'playwright';

export type TestRole = 'admin' | 'teacher' | 'student';

export interface RoleCredential {
  username: string;
  password: string;
}

export const TEST_CREDENTIALS: Record<TestRole, RoleCredential> = {
  admin: {
    username: process.env.TEST_ADMIN_USER || 'admin@00000001',
    password: process.env.TEST_ADMIN_PASSWORD || 'password',
  },
  teacher: {
    username: process.env.TEST_TEACHER_USER || 'guru@1000000101',
    password: process.env.TEST_TEACHER_PASSWORD || 'password',
  },
  student: {
    username: process.env.TEST_STUDENT_USER || '0083502001',
    password: process.env.TEST_STUDENT_PASSWORD || 'password',
  },
};

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export class AuthSessionPool {
  private readonly states = new Map<TestRole, StorageState>();

  constructor(
    private readonly browser: Browser,
    private readonly baseUrl: string
  ) {}

  async getStorageState(role: TestRole): Promise<StorageState> {
    const cached = this.states.get(role);
    if (cached) return cached;

    const cred = TEST_CREDENTIALS[role];
    const context = await this.browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await page.goto(`${this.baseUrl}/login`, { waitUntil: 'networkidle' });
      await page.locator('input[name="username"]').fill(cred.username);
      await page.locator('input[name="password"]').fill(cred.password);

      const [loginRes] = await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes('/api/login') && res.request().method() === 'POST',
          { timeout: 15000 }
        ),
        page.locator('form button').click(),
      ]);

      if (loginRes.status() !== 200) {
        const body = await loginRes.text().catch(() => '');
        throw new Error(
          `Login gagal untuk role "${role}" (${cred.username}): HTTP ${loginRes.status()} ${body}`
        );
      }

      await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15000 });
      await page.waitForLoadState('networkidle');

      const state = await context.storageState();
      this.states.set(role, state);
      return state;
    } finally {
      await context.close();
    }
  }

  async newContext(role: TestRole): Promise<BrowserContext> {
    const storageState = await this.getStorageState(role);
    return this.browser.newContext({
      storageState,
      viewport: { width: 1280, height: 800 },
    });
  }

  async newPage(role: TestRole): Promise<{ context: BrowserContext; page: Page }> {
    const context = await this.newContext(role);
    const page = await context.newPage();
    return { context, page };
  }

  async newGuestPage(): Promise<{ context: BrowserContext; page: Page }> {
    const context = await this.browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    return { context, page };
  }
}
