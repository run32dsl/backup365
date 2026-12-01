import { expect, test } from '@playwright/test';
import { LATE_HOME, homeScenario } from './screens.mjs';

// Tests sans navigateur ni serveur : le scénario simulé de l'accueil en retard (#734).

const NOW = Date.parse('2026-12-01T12:00:00Z');
const REAL = { id: 'plan-demo', scope: 'selection', selection: ['x'] };
const HOUR = 3_600_000;

interface Run {
  planName: string;
  itemId: string;
  result: string;
  finishedAt: string | null;
}

/**
 * Sources de la dernière exécution terminée de chaque plan parmi les cinq « Derniers événements »,
 * qui a plus de 26 h sans être citées par la carte « Sauvegarde ».
 */
function unlistedOldSources(runItems: Run[], lateBackups: { name: string }[]): string[] {
  const listed = runItems.filter((r) => r.finishedAt !== null);
  const starts = [...new Set(listed.map((r) => `${r.planName}|${r.finishedAt}`))].slice(0, 5);
  const late = new Set(lateBackups.map((b) => b.name));
  const seen = new Set<string>();
  const gaps: string[] = [];
  for (const start of starts) {
    const [plan, finishedAt] = start.split('|');
    if (seen.has(plan!)) continue;
    seen.add(plan!);
    if (NOW - Date.parse(finishedAt!) <= 26 * HOUR) continue;
    for (const r of listed) {
      if (r.planName === plan && r.finishedAt === finishedAt && !late.has(r.itemId)) {
        gaps.push(`${plan} : ${r.itemId}`);
      }
    }
  }
  return gaps;
}

const gapsOf = (scenario: typeof LATE_HOME): string[] => {
  const { runItems, overview } = homeScenario(scenario, REAL, NOW);
  return unlistedOldSources(runItems, overview.lateBackups);
};

test('accueil en retard : aucune source d’un plan sans exécution depuis 26 h n’est omise', () => {
  expect(gapsOf(LATE_HOME)).toEqual([]);
});

test('le contrôle repère le scénario d’avant #734 : 7 sources omises sur 8', () => {
  // Seule exécution des fichiers il y a 3 jours, un seul retard déclaré à la main.
  const before = { ...LATE_HOME, runs: LATE_HOME.runs.filter((r) => r.minutesAgo !== 300) };
  const { runItems } = homeScenario(before, REAL, NOW);
  expect(unlistedOldSources(runItems, [{ name: 'paul.moreau@exemple.fr' }])).toHaveLength(7);
});

test('accueil en retard : toute ligne « stale » de l’État des sources est en retard', () => {
  const { status, overview } = homeScenario(LATE_HOME, REAL, NOW);
  const stale = status.rows.filter((r: { state: string }) => r.state === 'stale');
  expect(overview.lateBackups.map((b: { name: string }) => b.name)).toEqual(
    stale.map((r: { displayName: string }) => r.displayName),
  );
});

test('accueil en retard : seul paul.moreau est en retard, daté avant la dernière exécution', () => {
  const { overview, items, runItems } = homeScenario(LATE_HOME, REAL, NOW);
  expect(overview.lateBackups).toEqual([
    {
      service: 'onedrive',
      name: 'paul.moreau@exemple.fr',
      lastSnapshotAt: new Date(NOW - 72 * HOUR + 45_000).toISOString(),
    },
  ]);
  const files = items.find((p: { name: string }) => p.name === 'Fichiers, quotidien');
  expect(files.compliance.state).toBe('late');
  expect(files.lastRun.status).toBe('success');
  expect(files.scope).toBe('all');
  const last = (runItems as Run[]).filter((r) => r.finishedAt === files.lastRun.finishedAt);
  expect(last).toHaveLength(8);
  expect(Date.parse(overview.lateBackups[0].lastSnapshotAt)).toBeLessThan(
    Date.parse(files.lastRun.startedAt),
  );
});

test('accueil en retard : le rapport des sources compte 8 sources pour le plan des fichiers', () => {
  const { status } = homeScenario(LATE_HOME, REAL, NOW);
  const files = status.rows.filter((r: { workload: string }) => r.workload !== 'mail');
  expect(files).toHaveLength(8);
  expect(files.filter((r: { state: string }) => r.state !== 'ok')).toEqual([
    expect.objectContaining({ sourceId: 'paul.moreau@exemple.fr', state: 'stale', ageHours: 71 }),
  ]);
});

test('un plan mail et OneDrive a une ligne par service', () => {
  const both = {
    plans: [{ name: 'Tout', dataTypes: ['mail', 'onedrive'], state: 'compliant' }],
    runs: [{ plan: 'Tout', minutesAgo: 60, result: 'success' }],
  };
  const { status } = homeScenario(both, REAL, NOW);
  expect(status.rows.map((r: { workload: string }) => r.workload)).toEqual(['mail', 'onedrive']);
});

test('un plan sans exécution depuis 3 jours met toutes ses sources en retard', () => {
  const stale = { ...LATE_HOME, runs: LATE_HOME.runs.filter((r) => r.minutesAgo !== 300) };
  expect(gapsOf(stale)).toEqual([]);
  expect(homeScenario(stale, REAL, NOW).overview.lateBackups).toHaveLength(8);
});
