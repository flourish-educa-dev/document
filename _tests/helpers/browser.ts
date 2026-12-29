import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page, type Response } from 'playwright';

export interface BrowserLaunchOptions {
  headed?: boolean;
  slowMo?: number;
}

export interface PageErrorReport {
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors: string[];
}

export interface PageGuard {
  report: PageErrorReport;
  reset: () => void;
  assertClean: (contextLabel?: string) => void;
}

const ARTIFACTS_DIR = path.resolve(process.cwd(), 'app/document/_tests/.artifacts');

export async function launchTestBrowser(options: BrowserLaunchOptions = {}): Promise<Browser> {
  const headless = !options.headed;
  const slowMo = options.slowMo ?? 0;
  const baseArgs = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];

  const bundledPath = chromium.executablePath();
  if (bundledPath && fs.existsSync(bundledPath)) {
    return chromium.launch({ headless, slowMo, args: baseArgs });
  }

  try {
    return await chromium.launch({
      channel: 'chrome',
      headless,
      slowMo,
      args: baseArgs,
    });
  } catch (err) {
    throw new Error(
      `Gagal meluncurkan browser Playwright (Chromium bawaan belum terpasang dan Google Chrome sistem tidak tersedia). ` +
        `Jalankan "bunx playwright install chromium" terlebih dahulu.\nDetail: ${(err as Error).message}`
    );
  }
}

export function attachPageGuard(page: Page): PageGuard {
  const report: PageErrorReport = {
    consoleErrors: [],
    pageErrors: [],
    serverErrors: [],
  };

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!text.startsWith('Failed to load resource:')) {
        report.consoleErrors.push(text);
      }
    }
  });

  page.on('pageerror', (err) => {
    report.pageErrors.push(err.message || String(err));
  });

  page.on('response', async (res: Response) => {
    const status = res.status();
    const url = res.url();
    if (status >= 500 && url.includes('/document')) {
      const body = await res.text().catch(() => '');
      const snippet = body.length > 300 ? `${body.slice(0, 300)}...` : body;
      report.serverErrors.push(`HTTP ${status} ${res.request().method()} ${url} => ${snippet}`);
    }
  });

  return {
    report,
    reset() {
      report.consoleErrors.length = 0;
      report.pageErrors.length = 0;
      report.serverErrors.length = 0;
    },
    assertClean(contextLabel = 'page') {
      const issues = [
        ...report.pageErrors.map((e) => `[PageError] ${e}`),
        ...report.serverErrors.map((e) => `[ServerError] ${e}`),
        ...report.consoleErrors.map((e) => `[ConsoleError] ${e}`),
      ];
      if (issues.length > 0) {
        throw new Error(
          `Terdeteksi runtime/server error pada ${contextLabel}:\n  - ${issues.join('\n  - ')}`
        );
      }
    },
  };
}

export async function saveFailureScreenshot(page: Page, testName: string): Promise<string | null> {
  try {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const safeName = testName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);
    const filePath = path.join(ARTIFACTS_DIR, `fail-${safeName}-${Date.now()}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    return filePath;
  } catch {
    return null;
  }
}
