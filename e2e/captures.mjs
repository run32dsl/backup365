import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { DEFAULT_LANG, launchOptions, requestedLang, signInAs } from './browser.mjs';
import { startDemoServer } from './demo-server.mjs';
import { reportCapturesDuration } from './durees.mjs';
import { SCREENS, WIDTHS } from './screens.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'captures');
// `pnpm run captures --lang=en-US` : même rendu attendu, quelle que soit la langue du navigateur.
const lang = requestedLang();
// La durée relevée couvre toute la commande, construction comprise quand elle a lieu.
const startedAt = performance.now();

// Construit d'abord : une capture d'une version périmée de l'interface serait trompeuse.
if (process.env['BACKUP365_SKIP_BUILD'] !== '1') {
  execFileSync('pnpm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
}
mkdirSync(outDir, { recursive: true });

// Un serveur par version affichée (« dev » sans commit, ou celle d'une image construite) et par
// largeur. Chaque écran rejoue ses actions à chaque largeur : sur un serveur partagé, le journal
// d'audit et le dossier de conformité inscriraient chaque recherche ou ouverture de fiche une fois
// par largeur (#712). Lancés ensemble : l'attente des plans ne s'additionne pas.
const widthsOf = (screen) => [...WIDTHS, ...(screen.extraWidths ?? [])];
const serverKey = (buildCommit, width) => `${buildCommit ?? 'dev'}@${width}`;
const targets = new Map();
for (const screen of SCREENS) {
  for (const width of widthsOf(screen)) {
    targets.set(serverKey(screen.buildCommit, width), screen.buildCommit);
  }
}
const keys = [...targets.keys()];
const started = await Promise.allSettled(
  keys.map((key) => startDemoServer({ settled: true, buildCommit: targets.get(key) })),
);
const servers = new Map();
started.forEach((result, i) => {
  if (result.status === 'fulfilled') servers.set(keys[i], result.value);
});
const stopServers = () => Promise.all([...servers.values()].map((server) => server.stop()));
const failed = started.find((result) => result.status === 'rejected');
if (failed) {
  await stopServers();
  throw failed.reason;
}
const written = [];
let browser;
try {
  browser = await chromium.launch(launchOptions(process.env, lang));
  for (const screen of SCREENS) {
    for (const width of widthsOf(screen)) {
      const server = servers.get(serverKey(screen.buildCommit, width));
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        baseURL: server.baseURL,
        locale: lang ?? DEFAULT_LANG,
        timezoneId: 'UTC',
        colorScheme: screen.scheme ?? 'light',
      });
      try {
        if (screen.role) await signInAs(context, server.baseURL, screen.role);
        const page = await context.newPage();
        await page.goto(`/${screen.hash}`);
        await page.locator('main').waitFor();
        await screen.prepare?.(page);
        const file = join(outDir, `${screen.name}-${width}.png`);
        // Une boîte de dialogue ouverte : capture à la taille de l'écran, comme la voit l'utilisateur.
        const hasDialog = (await page.locator('.dialog-backdrop').count()) > 0;
        await page.screenshot({ path: file, fullPage: !hasDialog });
        written.push(file);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  await stopServers();
}
for (const file of written) console.log(file.replace(`${root}/`, ''));
console.log(`${written.length} captures, navigateur en ${lang ?? DEFAULT_LANG}`);
reportCapturesDuration(performance.now() - startedAt, written.length);
