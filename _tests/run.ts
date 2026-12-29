import { launchTestBrowser } from './helpers/browser';
import { runSuites } from './helpers/runner';
import { explorerSuite } from './suites/explorer.suite';
import { templatesSuite } from './suites/templates.suite';
import { editorSuite } from './suites/editor.suite';
import { rbacSuite } from './suites/rbac.suite';

function parseCliArgs(argv: string[]) {
  let baseUrl = process.env.BASE_URL || 'http://localhost:3000';
  let suiteFilter: string | undefined;
  let nameFilter: string | undefined;
  let headed = process.env.HEADED === '1' || process.env.HEADED === 'true';
  let slowMo = Number(process.env.SLOW_MO || 0) || 0;

  for (const arg of argv) {
    if (arg === '--headed') headed = true;
    else if (arg.startsWith('--base-url=')) baseUrl = arg.slice('--base-url='.length);
    else if (arg.startsWith('--suite=')) suiteFilter = arg.slice('--suite='.length);
    else if (arg.startsWith('--filter=')) nameFilter = arg.slice('--filter='.length);
    else if (arg.startsWith('--slow-mo=')) slowMo = Number(arg.slice('--slow-mo='.length)) || 0;
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    suiteFilter,
    nameFilter,
    headed,
    slowMo,
  };
}

async function ensureServerReachable(baseUrl: string) {
  try {
    const res = await fetch(`${baseUrl}/login`, { signal: AbortSignal.timeout(5000) });
    if (res.status >= 500) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    throw new Error(
      `Server tidak dapat diakses di ${baseUrl}. Pastikan dev server sudah berjalan (mis. "bun run dev").\n` +
        `Detail: ${(err as Error).message}`
    );
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  await ensureServerReachable(opts.baseUrl);

  const browser = await launchTestBrowser({ headed: opts.headed, slowMo: opts.slowMo });
  try {
    const allSuites = [explorerSuite, templatesSuite, editorSuite, rbacSuite];

    const summary = await runSuites(allSuites, {
      baseUrl: opts.baseUrl,
      browser,
      suiteFilter: opts.suiteFilter,
      nameFilter: opts.nameFilter,
    });

    process.exitCode = summary.failed > 0 ? 1 : 0;
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('\n[E2E Runner Error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
