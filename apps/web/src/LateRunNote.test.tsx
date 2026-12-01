import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StatusReport } from '@backup365/core';
import { RunsView } from './activities/RunsPage.js';
import { lateRunNotes, type RunEvent, type RunItem } from './activities/runs.js';
import { latePlanNames, lateMessage } from './Home.js';
import { LatestEvents } from './HomeCoverage.js';
import { quoted } from './format.js';
import { lateSourcesNote, runLabel, type PlanItem } from './plans.js';
import { PlansCompliance } from './status/PlansCompliance.js';

/** #702 : une exécution « Réussie » qui laisse une source en retard le dit, avec les mots d'État des sources. */

type Row = StatusReport['rows'][number];

const row = (
  name: string,
  state: Row['state'],
  last: string | null,
  over: Partial<Row> = {},
): Row => ({
  sourceId: name,
  displayName: name,
  kind: 'mailbox',
  workload: 'onedrive',
  lastSnapshotAt: last,
  ageHours: null,
  state,
  ...over,
});

const LATE = 'late@example.test';
const rows: Row[] = [
  ...Array.from({ length: 4 }, (_, i) => row(`ok${i}@example.test`, 'ok', '2026-12-01T03:20:00Z')),
  row(LATE, 'stale', '2026-11-28T05:15:00Z'),
  ...Array.from({ length: 3 }, (_, i) =>
    row(`site${i}`, 'ok', '2026-12-01T03:30:00Z', { kind: 'site', workload: undefined }),
  ),
];

const report: StatusReport = {
  rows,
  maxAgeHours: 26,
  generatedAt: '2026-12-01T06:00:00.000Z',
} as unknown as StatusReport;

const plan = (over: Partial<PlanItem>): PlanItem =>
  ({
    id: 'od',
    name: 'OneDrive et SharePoint Services',
    scope: 'all',
    dataTypes: ['onedrive', 'sharepoint'],
    rpoHours: 24,
    retentionDays: 30,
    createdAt: '2026-11-01T00:00:00Z',
    compliance: {
      state: 'late',
      lastSuccessAt: '2026-12-01T04:15:00Z',
      lastRestorePointAt: '2026-12-01T04:15:00Z',
    },
    running: false,
    lastRun: {
      status: 'success',
      startedAt: '2026-12-01T03:15:00Z',
      finishedAt: '2026-12-01T04:15:00Z',
      noSnapshotReason: null,
    },
    ...over,
  }) as PlanItem;

const run = (over: Partial<RunItem>): RunItem => ({
  id: 1,
  planId: 'od',
  planName: 'OneDrive et SharePoint Services',
  itemId: 'x',
  startedAt: '2026-12-01T03:15:00Z',
  finishedAt: '2026-12-01T04:15:00Z',
  durationMs: 3_600_000,
  result: 'success',
  itemsSaved: 318,
  sourceBytes: null,
  ...over,
});

const event = (over: Partial<RunItem>): RunEvent => {
  const r = run(over);
  return { ...r, runs: [r] };
};

const NOTE =
  '1 source sur 8 non sauvegardée : OneDrive, late@example.test, dernière réussite le 28/11/2026 05:15 UTC';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('lateSourcesNote, au mot « non sauvegardée »', () => {
  const p = plan({});
  const of = (types: PlanItem['dataTypes'], r: Row[]) =>
    lateSourcesNote(
      { dataTypes: types, lastSuccessAt: p.compliance.lastSuccessAt },
      { ...report, rows: r },
      'unsaved',
    )?.text;

  it('is the État des sources note with the same data, only the word changes', () => {
    const late = lateSourcesNote({ ...p, lastSuccessAt: p.compliance.lastSuccessAt }, report);
    expect(late?.text).toBe(NOTE.replace('non sauvegardée', 'en retard'));
    expect(of(p.dataTypes, rows)).toBe(NOTE);
  });

  it('agrees with the source noun and the count', () => {
    const odRows = rows.filter((r) => r.kind !== 'site');
    expect(of(['onedrive'], odRows)).toMatch(/^1 compte sur 5 non sauvegardé : /);
    const two = [...odRows, row('b@example.test', 'stale', '2026-11-27T05:15:00Z')];
    expect(of(['onedrive'], two)).toBe('2 comptes sur 6 non sauvegardés');
    const mail = two.map((r) => ({ ...r, workload: 'mail' as const }));
    expect(of(['mail'], mail)).toBe('2 boîtes sur 6 non sauvegardées');
  });
});

describe('lateRunNotes', () => {
  it('notes the latest finished success of a late plan only', () => {
    const events = [
      event({ id: 3, result: 'running', startedAt: '2026-12-01T05:00:00Z', finishedAt: null }),
      event({ id: 2 }),
      event({ id: 1, startedAt: '2026-11-30T03:15:00Z' }),
    ];
    expect([...lateRunNotes(events, [plan({})], report)]).toEqual([[2, NOTE]]);
  });

  it('gives no note to a run whose plan has no late source, nor without the report', () => {
    const events = [event({ id: 2 })];
    const ok = plan({ compliance: { ...plan({}).compliance, state: 'compliant' } });
    expect(lateRunNotes(events, [ok], report).size).toBe(0);
    expect(lateRunNotes(events, [plan({})], null).size).toBe(0);
    expect(lateRunNotes([event({ id: 2, result: 'failed' })], [plan({})], report).size).toBe(0);
  });

  it('notes no older success when the last run of the plan is not listed (filter « Réussie »)', () => {
    const failedLast = plan({
      lastRun: {
        status: 'failed',
        startedAt: '2026-12-01T05:00:00Z',
        finishedAt: '2026-12-01T05:02:00Z',
        noSnapshotReason: null,
      },
    });
    expect(lateRunNotes([event({ id: 2 })], [failedLast], report).size).toBe(0);
    const older = [
      event({ id: 1, startedAt: '2026-11-30T03:15:00Z', finishedAt: '2026-11-30T04:15:00Z' }),
    ];
    expect(lateRunNotes(older, [plan({})], report).size).toBe(0);
  });

  it('counts only the selection of a restricted plan, and gives no note without it', () => {
    const mine = plan({ scope: 'selection', selection: ['ok0@example.test', 'ok1@example.test'] });
    expect(lateRunNotes([event({ id: 2 })], [mine], report).size).toBe(0);
    const withLate = plan({ scope: 'selection', selection: ['ok0@example.test', LATE] });
    expect(lateRunNotes([event({ id: 2 })], [withLate], report).get(2)).toMatch(
      /^1 source sur 2 non sauvegardée : /,
    );
    const operator = plan({ scope: 'selection', selection: undefined });
    expect(lateRunNotes([event({ id: 2 })], [operator], report).size).toBe(0);
  });
});

describe('Activités › Sauvegardes et Derniers événements', () => {
  it('keeps « Réussie » and adds the note under the badge, in the table and the card', () => {
    const html = renderToStaticMarkup(
      <RunsView
        state={{ items: [run({ id: 2 })], limit: 20 }}
        filter={{ planId: '', result: '' }}
        lateNotes={(r) => lateRunNotes(r, [plan({})], report)}
      />,
    );
    expect(html).toContain('Réussie');
    // Dans la cellule « Résultat », lue en tableau comme en carte (pas `table-only`).
    expect(html).toMatch(
      /class="card-nolabel run-result"[^>]*><div>.*Réussie.*<small class="state-note">1 source sur 8 non sauvegardée/,
    );
    expect(text(html)).toContain(text(NOTE));
  });

  it('shows no note for a run without a late source', () => {
    const ok = plan({ compliance: { ...plan({}).compliance, state: 'compliant' } });
    const html = renderToStaticMarkup(
      <RunsView
        state={{ items: [run({ id: 2 })], limit: 20 }}
        filter={{ planId: '', result: '' }}
        lateNotes={(r) => lateRunNotes(r, [ok], report)}
      />,
    );
    expect(html).toContain('Réussie');
    expect(html).not.toContain('non sauvegard');
  });

  it('gives the same note in « Derniers événements » of the Accueil', () => {
    const html = renderToStaticMarkup(
      <LatestEvents
        items={[run({ id: 2 })]}
        plans={[plan({})]}
        sources={report}
        onRetry={() => {}}
      />,
    );
    expect(text(html)).toContain(text(NOTE));
  });
});

describe('Accueil, carte « Sauvegarde »', () => {
  const late = [
    { service: 'onedrive' as const, name: LATE, lastSnapshotAt: '2026-11-28T05:15:00Z' },
  ];

  it('names the plan of the only late backup', () => {
    const names = latePlanNames(
      late,
      [plan({}), plan({ id: 'm', name: 'Mails', dataTypes: ['mail'] })],
      report,
    );
    expect(names).toEqual(['OneDrive et SharePoint Services']);
    expect(lateMessage(late, names)).toBe(
      '1 sauvegarde en retard : OneDrive, late@example.test (plan « OneDrive et SharePoint Services »), dernière réussite le 28/11/2026 05:15 UTC.',
    );
  });

  it('names no plan without the report or with several late backups', () => {
    expect(latePlanNames(late, [plan({})], null)).toEqual([]);
    expect(latePlanNames([...late, ...late], [plan({})], report)).toEqual([]);
  });

  it('picks the late row among namesakes, and names nothing if still ambiguous', () => {
    const namesake = row(LATE, 'ok', '2026-12-01T03:20:00Z', { sourceId: 'other' });
    const only = plan({ id: 's', name: 'Seul', scope: 'selection', selection: [LATE] });
    const withNamesake = { ...report, rows: [namesake, ...rows] };
    expect(latePlanNames(late, [only], withNamesake)).toEqual(['Seul']);
    const twoLate = { ...report, rows: [{ ...namesake, state: 'stale' as const }, ...rows] };
    expect(latePlanNames(late, [only], twoLate)).toEqual([]);
  });

  it('names several plans covering the same source', () => {
    expect(lateMessage(late, ['A', 'B'])).toContain(`(plans ${quoted('A')}, ${quoted('B')})`);
  });
});

describe('État des sources : même heure que l’Accueil et Activités', () => {
  it('dates the last run by its start', () => {
    const last = plan({}).lastRun;
    expect(runLabel(last, false, true)).toBe('Réussie, 01/12/2026 03:15');
    expect(runLabel(last, false)).toBe('Réussie, 01/12/2026 04:15');
  });

  it('shows 03:15 under « Dernière exécution (UTC) »', () => {
    const p = plan({});
    const html = renderToStaticMarkup(
      <PlansCompliance
        report={
          {
            ...report,
            plans: {
              counts: { compliant: 0, late: 1, failed: 0 },
              nonCompliant: [
                {
                  id: p.id,
                  name: p.name,
                  dataTypes: p.dataTypes,
                  state: 'late',
                  lastSuccessAt: p.compliance.lastSuccessAt,
                  lastRun: p.lastRun,
                },
              ],
            },
          } as unknown as StatusReport
        }
      />,
    );
    expect(html).toContain('Dernière exécution (UTC)');
    expect(html).toContain('Réussie, 01/12/2026 03:15');
    expect(html).not.toContain('04:15');
  });
});
