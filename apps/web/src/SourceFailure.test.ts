import { describe, expect, it } from 'vitest';
import { annotateFailures, type StatusReport } from '@backup365/core';
import { failureBanner, type PlanItem } from './plans.js';
import { failureNote, lateCause, sortRows } from './StatusView.js';
import { backupAge, backupAt } from './status/model.js';
import { dateTimeOrDash } from './format.js';

type Row = StatusReport['rows'][number];

const at = '2026-11-25T07:36:00.000Z';
const failing: Row = {
  kind: 'mailbox',
  sourceId: 'a@example.test',
  displayName: 'a@example.test',
  workload: 'mail',
  lastSnapshotAt: at,
  ageHours: 0,
  state: 'ok',
  failure: {
    planId: 'p1',
    plan: 'Boîte direction, quotidien',
    at,
    coveredBy: { plan: 'Messagerie Direction', at },
  },
};
const fine: Row = { ...failing, sourceId: 'b@example.test', displayName: 'b@example.test' };
delete fine.failure;

const plan = {
  id: 'p1',
  name: 'Boîte direction, quotidien',
  compliance: { state: 'failed', lastSuccessAt: null },
  lastRun: { status: 'failed', startedAt: at, finishedAt: at, failureCause: 'backup_errors' },
} as unknown as PlanItem;

const report = (rows: Row[]) => ({ rows, maxAgeHours: 26, generatedAt: at });

describe('source covered by a failed plan', () => {
  it('names the failed plan, its date and the plan that still covers the source', () => {
    expect(failureNote(failing)).toBe(
      'Plan « Boîte direction, quotidien » : échec le 25/11/2026 07:36 UTC · dernière réussite par « Messagerie Direction » le 25/11/2026 07:36 UTC',
    );
    expect(failureNote(fine)).toBeUndefined();
  });

  it('dates the success of the other plan by the start of its run, not the restore point (#706)', () => {
    // Point de restauration à 09:19, exécution de « Messagerie Direction » de 09:20 à 09:21.
    const restorePoint = '2026-12-01T09:19:30.000Z';
    const row: Row = { ...fine, lastSnapshotAt: restorePoint };
    const plans = [
      { id: 'p1', name: 'Boîte direction, quotidien', dataTypes: ['mail'] as const },
      { id: 'p2', name: 'Messagerie Direction', dataTypes: ['mail'] as const },
    ];
    const runs = {
      p1: [{ startedAt: restorePoint, finishedAt: restorePoint, status: 'failed' as const }],
      p2: [
        {
          startedAt: '2026-12-01T09:20:10.000Z',
          finishedAt: '2026-12-01T09:21:00.000Z',
          status: 'success' as const,
        },
      ],
    };
    const [annotated] = annotateFailures([row], plans, (id) => (id === 'p1' ? runs.p1 : runs.p2));
    expect(annotated?.failure?.coveredBy?.at).toBe('2026-12-01T09:20:10.000Z');
    // Réussite postérieure à l'échec : la ligne suit cette sauvegarde (#718).
    expect(annotated && dateTimeOrDash(backupAt(annotated))).toBe('01/12/2026 09:20');
  });

  it('is up to date when another plan backed it up after the failure (#718)', () => {
    const failedAt = '2026-12-01T12:51:00.000Z';
    const later = '2026-12-01T12:52:00.000Z';
    const plans = [
      { id: 'p1', name: 'Boîte direction, quotidien', dataTypes: ['mail'] as const },
      { id: 'p2', name: 'Messagerie Direction', dataTypes: ['mail'] as const },
    ];
    const runsOf = (id: string) =>
      id === 'p1'
        ? [{ startedAt: failedAt, finishedAt: failedAt, status: 'failed' as const }]
        : [
            {
              startedAt: later,
              finishedAt: '2026-12-01T12:53:00.000Z',
              status: 'success' as const,
            },
          ];
    const row: Row = { ...fine, lastSnapshotAt: failedAt };
    const [annotated] = annotateFailures([row], plans, runsOf);
    expect(annotated && failureNote(annotated)).toBe(
      'Plan « Boîte direction, quotidien » : échec le 01/12/2026 12:51 UTC, boîte sauvegardée ensuite par « Messagerie Direction ».',
    );
    expect(annotated && dateTimeOrDash(backupAt(annotated))).toBe('01/12/2026 12:52');
    expect(annotated && lateCause('mail', [annotated, fine])).toBe('');
    // Sans réussite postérieure : en échec, et jamais l'heure de l'échec dans la colonne.
    const [alone] = annotateFailures([row], plans.slice(0, 1), runsOf);
    expect(alone && dateTimeOrDash(backupAt(alone))).toBe('—');
    expect(alone && backupAge(alone, '2026-12-01T13:00:00.000Z')).toBeNull();
    expect(alone && lateCause('mail', [alone, fine])).toBe('1 boîte sur 2 en échec');
  });

  it('sorts first and counts as a failure in the service', () => {
    expect(sortRows([fine, failing])[0]).toBe(failing);
    expect(lateCause('mail', [failing, fine])).toBe('1 boîte sur 2 en échec');
  });

  it('says the data stays covered, naming the other plan, instead of unprotected', () => {
    expect(failureBanner(plan, true, report([failing])).consequence).toBe(
      'Ces données restent couvertes par «\u202FMessagerie Direction\u202F» (dernière réussite 25/11/2026 07:36 UTC).',
    );
    expect(failureBanner(plan, true, report([failing, fine])).consequence).toBe(
      'Ces données restent couvertes par «\u202FMessagerie Direction\u202F» (dernière réussite 25/11/2026 07:36 UTC).',
    );
  });

  it('keeps the unprotected warning when a source has no other plan', () => {
    const alone: Row = { ...failing, failure: { planId: 'p1', plan: 'x', at } };
    expect(failureBanner(plan, true, report([failing, alone])).consequence).toBe(
      'Ces données ne sont pas encore protégées.',
    );
    expect(failureBanner(plan, true).consequence).toBe('Ces données ne sont pas encore protégées.');
  });
});
