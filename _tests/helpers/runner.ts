import type { Browser, BrowserContext, Page } from 'playwright';
import { AuthSessionPool, type TestRole } from './auth';
import { attachPageGuard, saveFailureScreenshot, type PageGuard } from './browser';

export interface OpenedPage {
  context: BrowserContext;
  page: Page;
  guard: PageGuard;
  close: () => Promise<void>;
}

export interface TestContext {
  baseUrl: string;
  browser: Browser;
  auth: AuthSessionPool;
  openAs: (role: TestRole) => Promise<OpenedPage>;
  openGuest: () => Promise<OpenedPage>;
}

export interface TestCase {
  name: string;
  fn: (ctx: TestContext) => Promise<void>;
}

export interface TestSuite {
  id: string;
  title: string;
  tests: TestCase[];
}

export function defineSuite(id: string, title: string, tests: TestCase[]): TestSuite {
  return { id, title, tests };
}

export interface RunOptions {
  baseUrl: string;
  browser: Browser;
  suiteFilter?: string;
  nameFilter?: string;
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  failures: Array<{ suite: string; test: string; error: string; screenshot?: string | null }>;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
};

export async function runSuites(suites: TestSuite[], options: RunOptions): Promise<RunSummary> {
  const auth = new AuthSessionPool(options.browser, options.baseUrl);
  const summary: RunSummary = { total: 0, passed: 0, failed: 0, failures: [] };

  const activeSuites = suites.filter((s) => {
    if (!options.suiteFilter) return true;
    const f = options.suiteFilter.toLowerCase();
    return s.id.toLowerCase().includes(f) || s.title.toLowerCase().includes(f);
  });

  console.log(`\n${ANSI.bold}${ANSI.cyan}▶ Menjalankan Playwright Automation Test — Sub App E-Dokumen${ANSI.reset}`);
  console.log(`${ANSI.dim}  Base URL: ${options.baseUrl}${ANSI.reset}`);
  if (options.suiteFilter) console.log(`${ANSI.dim}  Suite filter: ${options.suiteFilter}${ANSI.reset}`);
  if (options.nameFilter) console.log(`${ANSI.dim}  Test filter: ${options.nameFilter}${ANSI.reset}`);

  for (const suite of activeSuites) {
    const filteredTests = suite.tests.filter((t) => {
      if (!options.nameFilter) return true;
      return t.name.toLowerCase().includes(options.nameFilter.toLowerCase());
    });
    if (filteredTests.length === 0) continue;

    console.log(`\n${ANSI.bold}[${suite.id}] ${suite.title}${ANSI.reset}`);

    for (const testCase of filteredTests) {
      summary.total++;
      const opened: Array<{ context: BrowserContext; page: Page }> = [];

      const track = (context: BrowserContext, page: Page): OpenedPage => {
        const guard = attachPageGuard(page);
        opened.push({ context, page });
        return {
          context,
          page,
          guard,
          close: async () => {
            const idx = opened.findIndex((o) => o.context === context);
            if (idx >= 0) opened.splice(idx, 1);
            await context.close().catch(() => {});
          },
        };
      };

      const ctx: TestContext = {
        baseUrl: options.baseUrl,
        browser: options.browser,
        auth,
        openAs: async (role: TestRole) => {
          const { context, page } = await auth.newPage(role);
          return track(context, page);
        },
        openGuest: async () => {
          const { context, page } = await auth.newGuestPage();
          return track(context, page);
        },
      };

      const startedAt = Date.now();
      try {
        await testCase.fn(ctx);
        const duration = Date.now() - startedAt;
        summary.passed++;
        console.log(`  ${ANSI.green}✓${ANSI.reset} ${testCase.name} ${ANSI.dim}(${duration}ms)${ANSI.reset}`);
      } catch (err) {
        const duration = Date.now() - startedAt;
        summary.failed++;
        const message = err instanceof Error ? err.message : String(err);

        let screenshotPath: string | null = null;
        const lastOpen = opened[opened.length - 1];
        if (lastOpen) {
          screenshotPath = await saveFailureScreenshot(lastOpen.page, `${suite.id}-${testCase.name}`);
        }

        summary.failures.push({
          suite: suite.id,
          test: testCase.name,
          error: message,
          screenshot: screenshotPath,
        });

        console.log(`  ${ANSI.red}✗${ANSI.reset} ${testCase.name} ${ANSI.dim}(${duration}ms)${ANSI.reset}`);
        console.log(`    ${ANSI.red}${message.replace(/\n/g, '\n    ')}${ANSI.reset}`);
        if (screenshotPath) {
          console.log(`    ${ANSI.yellow}Screenshot: ${screenshotPath}${ANSI.reset}`);
        }
      } finally {
        for (const item of opened) {
          await item.context.close().catch(() => {});
        }
      }
    }
  }

  console.log(`\n${ANSI.bold}──────────────────────────────────────────${ANSI.reset}`);
  console.log(
    `${ANSI.bold}Ringkasan:${ANSI.reset} ${ANSI.green}${summary.passed} lulus${ANSI.reset}, ` +
      `${summary.failed > 0 ? ANSI.red : ANSI.dim}${summary.failed} gagal${ANSI.reset}, ` +
      `${summary.total} total`
  );

  return summary;
}
