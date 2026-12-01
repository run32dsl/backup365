import { describe, expect, it } from 'vitest';
import { annotateBackupStarts, annotateFailures, type PlanRun } from './protection-plan.js';
import { buildServiceSummaries, effectiveState, isFailing, type StatusRow } from './status.js';

const row = (id: string, workload: StatusRow['workload'] = 'mail'): StatusRow => ({
  kind: 'mailbox',
  sourceId: id,
  displayName: id,
  workload,
  lastSnapshotAt: '2026-11-25T07:36:00.000Z',
  ageHours: 0,
  state: 'ok',
});

const run = (status: PlanRun['status'], at: string): PlanRun => ({
  startedAt: at,
  finishedAt: at,
  status,
});

const failedPlan = {
  id: 'p1',
  name: 'Boîte direction, quotidien',
  dataTypes: ['mail'] as const,
  scope: 'selection' as const,
  selection: ['a@example.test'],
};
const goodPlan = {
  id: 'p2',
  name: 'Messagerie Direction',
  dataTypes: ['mail'] as const,
  scope: 'all' as const,
};
const runs: Record<string, PlanRun[]> = {
  p1: [run('failed', '2026-11-25T07:36:00.000Z')],
  p2: [run('success', '2026-11-25T07:36:00.000Z')],
};

describe('annotateFailures', () => {
  const rows = [row('a@example.test'), row('b@example.test')];

  it('marks a source covered by one failed and one successful plan as failed, naming both', () => {
    const [a, b] = annotateFailures(rows, [failedPlan, goodPlan], (id) => runs[id] ?? []);
    expect(a?.failure).toEqual({
      planId: 'p1',
      plan: 'Boîte direction, quotidien',
      at: '2026-11-25T07:36:00.000Z',
      coveredBy: { plan: 'Messagerie Direction', at: '2026-11-25T07:36:00.000Z' },
    });
    expect(a && effectiveState(a)).toBe('missing');
    expect(b?.failure).toBeUndefined();
    expect(b && effectiveState(b)).toBe('ok');
  });

  it('dates the failure by the start of its run, like Plans and the home page (#730)', () => {
    const failed: PlanRun = {
      startedAt: '2026-12-01T02:24:00.000Z',
      finishedAt: '2026-12-01T02:27:00.000Z',
      status: 'failed',
    };
    const [a] = annotateFailures(rows, [failedPlan], () => [failed]);
    expect(a?.failure?.at).toBe('2026-12-01T02:24:00.000Z');
  });

  it('has no coveredBy when no other plan succeeded, and ignores a running last run', () => {
    const [a] = annotateFailures(rows, [failedPlan], (id) => runs[id] ?? []);
    expect(a?.failure?.coveredBy).toBeUndefined();
    const running: PlanRun = {
      startedAt: '2026-11-25T08:00:00.000Z',
      finishedAt: null,
      status: 'running',
    };
    const [again] = annotateFailures(rows, [failedPlan], () => [running, ...(runs.p1 ?? [])]);
    expect(again?.failure?.plan).toBe('Boîte direction, quotidien');
  });

  it('makes the service failed instead of up to date', () => {
    const annotated = annotateFailures(rows, [failedPlan, goodPlan], (id) => runs[id] ?? []);
    const mail = buildServiceSummaries(
      annotated,
      [
        {
          ...failedPlan,
          dataTypes: ['mail'],
          retentionDays: 30,
          rpoHours: 24,
          createdAt: '2026-11-01T00:00:00Z',
          selection: ['a@example.test'],
        },
      ],
      26,
      new Date('2026-11-25T08:00:00Z'),
    ).find((s) => s.service === 'mail');
    expect(mail?.state).toBe('missing');
  });
});

describe('the state of a source follows its latest backup (#718)', () => {
  // Point de restauration à 12:51, à l'heure de l'échec de « Boîte direction, quotidien ».
  const failedAt = '2026-12-01T12:51:00.000Z';
  const rows = [{ ...row('a@example.test'), lastSnapshotAt: failedAt }];
  const success = (startedAt: string): PlanRun => ({
    startedAt,
    finishedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(),
    status: 'success',
  });

  it('is up to date, dated by the start of the later successful run of another plan', () => {
    const later = '2026-12-01T12:52:00.000Z';
    const runsOf = (id: string) => (id === 'p1' ? [run('failed', failedAt)] : [success(later)]);
    const [a] = annotateFailures(rows, [failedPlan, goodPlan], runsOf);
    expect(a?.failure?.backedUpAfter).toEqual({ plan: 'Messagerie Direction', at: later });
    expect(a?.lastBackupStartedAt).toBe(later);
    expect(a && effectiveState(a)).toBe('ok');
    expect(a && isFailing(a)).toBe(false);
  });

  it('stays failed, dated by its last success, without a success after the failure', () => {
    const before = '2026-11-30T12:51:00.000Z';
    const runsOf = (id: string) => (id === 'p1' ? [run('failed', failedAt), success(before)] : []);
    const [a] = annotateFailures(rows, [failedPlan, goodPlan], runsOf);
    expect(a?.failure?.backedUpAfter).toBeUndefined();
    expect(a && effectiveState(a)).toBe('missing');
    expect(a?.lastBackupStartedAt).toBe(before);
  });

  it('stays failed when the success started before the failure ended, or copied nothing', () => {
    // Échec de 12:40 à 12:51, réussite de 12:45 à 12:50 : rien n'est sauvegardé après 12:51.
    const longFailure: PlanRun = {
      startedAt: '2026-12-01T12:40:00.000Z',
      finishedAt: failedAt,
      status: 'failed',
    };
    const overlap = (id: string) =>
      id === 'p1' ? [longFailure] : [success('2026-12-01T12:45:00.000Z')];
    const [a] = annotateFailures(rows, [failedPlan, goodPlan], overlap);
    expect(a?.failure?.backedUpAfter).toBeUndefined();
    expect(a && effectiveState(a)).toBe('missing');
    const empty: PlanRun = {
      ...success('2026-12-01T12:52:00.000Z'),
      noSnapshotReason: 'no_content',
    };
    const nothing = (id: string) => (id === 'p1' ? [run('failed', failedAt)] : [empty]);
    const [b] = annotateFailures(rows, [failedPlan, goodPlan], nothing);
    expect(b?.failure?.backedUpAfter).toBeUndefined();
    expect(b?.lastBackupStartedAt).toBeNull();
  });

  it('has no date when it never succeeded: never the time of a failed run', () => {
    const [a] = annotateFailures(rows, [failedPlan], () => [run('failed', failedAt)]);
    expect(a && effectiveState(a)).toBe('missing');
    expect(a?.lastBackupStartedAt).toBeNull();
  });
});

describe('dates by the run start, not by the restore point (#706)', () => {
  // L'exécution de « Messagerie Direction » démarre à 09:20:10 et finit à 09:21, le point de
  // restauration est daté 09:20:30 : les autres écrans la datent de 09:20.
  const snapshot = '2026-12-01T09:20:30.000Z';
  const started = '2026-12-01T09:20:10.000Z';
  const finished = '2026-12-01T09:21:00.000Z';
  const rows = [{ ...row('a@example.test'), lastSnapshotAt: snapshot }];
  const runsOf = (id: string): PlanRun[] =>
    id === 'p1'
      ? [run('failed', snapshot)]
      : [{ startedAt: started, finishedAt: finished, status: 'success' }];

  it('dates the success of another plan by the start of its run', () => {
    const [a] = annotateFailures(rows, [failedPlan, goodPlan], runsOf);
    expect(a?.failure?.coveredBy).toEqual({ plan: 'Messagerie Direction', at: started });
  });

  it('dates the last backup of a source by the start of the run that produced it', () => {
    const [a] = annotateBackupStarts(rows, [failedPlan, goodPlan], runsOf);
    expect(a?.lastSnapshotAt).toBe(snapshot);
    expect(a?.lastBackupStartedAt).toBe(started);
  });

  it('takes the first run ending after the restore point, on this source only', () => {
    const own: PlanRun[] = [
      { itemId: 'b@example.test', startedAt: started, finishedAt: started, status: 'success' },
      { itemId: 'a@example.test', startedAt: started, finishedAt: finished, status: 'success' },
      {
        itemId: 'a@example.test',
        startedAt: '2026-12-01T08:00:00.000Z',
        finishedAt: '2026-12-01T08:05:00.000Z',
        status: 'success',
      },
    ];
    const [a] = annotateBackupStarts(rows, [goodPlan], () => own);
    expect(a?.lastBackupStartedAt).toBe(started);
    const [none] = annotateBackupStarts(rows, [goodPlan], () => [own[0]!, own[2]!]);
    expect(none).toEqual(rows[0]);
  });

  it('leaves the row as is without a run that produced the restore point', () => {
    const empty: PlanRun = { ...run('success', finished), noSnapshotReason: 'no_content' };
    expect(annotateBackupStarts(rows, [failedPlan], runsOf)).toEqual(rows);
    expect(annotateBackupStarts(rows, [goodPlan], () => [empty])).toEqual(rows);
    const onedrive = { ...goodPlan, dataTypes: ['onedrive'] as const };
    expect(annotateBackupStarts(rows, [onedrive], runsOf)).toEqual(rows);
  });

  it('never takes a successful run that started after the backup (#708)', () => {
    // Sauvegarde du 28/11 06:49 ; l'exécution du 01/12 04:49 ne l'a pas copiée.
    const old = [{ ...row('a@example.test'), lastSnapshotAt: '2026-11-28T06:49:00.000Z' }];
    const later: PlanRun = {
      itemId: 'a@example.test',
      startedAt: '2026-12-01T04:49:00.000Z',
      finishedAt: '2026-12-01T05:49:00.000Z',
      status: 'success',
    };
    expect(annotateBackupStarts(old, [goodPlan], () => [later])).toEqual(old);
    const producer: PlanRun = {
      ...later,
      startedAt: '2026-11-28T06:30:00.000Z',
      finishedAt: '2026-11-28T07:00:00.000Z',
    };
    const [a] = annotateBackupStarts(old, [goodPlan], () => [later, producer]);
    expect(a?.lastBackupStartedAt).toBe(producer.startedAt);
  });
});
