import {
  NIGHT_WINDOW,
  currentRunSlot,
  nightWindowStart,
  planCompliance,
  scheduleWindowLabel,
} from '@backup365/core';
import { describe, expect, it } from 'vitest';
import { DEMO_MAILBOXES, createDemoHandle, demoMailRuns, seedDemo } from './demo.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { testAuth } from './test-support.js';

/** Instant des captures de l'issue #728 (01/12/2026 16:32 UTC). */
const CAPTURE = Date.UTC(2026, 11, 1, 16, 32);
const MINUTE = 60_000;

/** Démarrages de la démo : l'heure des captures, puis toutes les 20 min d'une journée. */
const STARTS = [CAPTURE, ...Array.from({ length: 71 }, (_, k) => CAPTURE + (k + 1) * 20 * MINUTE)];

const { auth } = testAuth();

async function seeded(now: number) {
  const plans = SqlitePlanStore.open(':memory:');
  await seedDemo(auth, undefined, now, plans);
  const runs = plans.list().flatMap((plan) =>
    plans.listRuns(plan.id, 1000).map((run) => ({
      ...run,
      plan,
      start: Date.parse(run.startedAt),
      end: Date.parse(run.finishedAt!),
    })),
  );
  return { plans, runs };
}

/** Heure locale du serveur dans la fenêtre de nuit (22 h – 6 h). */
const atNight = (ms: number) => {
  const h = new Date(ms).getHours();
  return h >= NIGHT_WINDOW.startHour || h < NIGHT_WINDOW.endHour;
};

describe('nuits de la démo (issue #728)', () => {
  it.each(STARTS)(
    'démarrage à %d : passages de nuit, jamais deux à la fois, états stables',
    async (now) => {
      const { plans, runs } = await seeded(now);
      for (const run of runs) {
        expect(run.finishedAt).not.toBeNull();
        expect(run.end).toBeLessThanOrEqual(now);
        // Un plan « planifié la nuit » ne tourne de jour que lancé à la main : la démo n'en sème
        // aucun, toutes ses exécutions de plans de nuit sont donc nocturnes.
        if (scheduleWindowLabel(run.plan.rpoHours)) expect(atNight(run.start)).toBe(true);
      }
      // Une exécution : les éléments d'un plan ouverts au même instant (#598).
      const executions = new Map<string, { start: number; end: number }>();
      for (const run of runs) {
        const key = `${run.plan.id} ${run.startedAt}`;
        const known = executions.get(key);
        executions.set(key, { start: run.start, end: Math.max(known?.end ?? 0, run.end) });
      }
      const ordered = [...executions.values()].sort((a, b) => a.start - b.start);
      for (let i = 1; i < ordered.length; i++) {
        expect(ordered[i]!.start).toBeGreaterThanOrEqual(ordered[i - 1]!.end);
      }
      // Jamais deux plans à la même minute.
      const minutes = ordered.map((e) => Math.floor(e.start / MINUTE));
      expect(new Set(minutes).size).toBe(minutes.length);

      const byName = (name: string) => plans.list().find((p) => p.name === name)!;
      const compliant = byName('Boîtes mail, quotidien');
      const failing = byName('Boîte direction, quotidien');
      const own = (id: string) => runs.filter((r) => r.planId === id);
      expect(planCompliance(24, own(compliant.id), new Date(now)).state).toBe('compliant');
      expect(planCompliance(24, own(failing.id), new Date(now)).state).toBe('failed');
      // Démarrée la nuit, la console trouve le créneau courant du plan en échec déjà exécuté : le
      // planificateur ne le relance pas (sinon l'exécuteur simulé le rendrait conforme).
      const windowStart = nightWindowStart(new Date(now));
      const slot = currentRunSlot(failing, new Date(now));
      if (windowStart && slot >= windowStart) {
        expect(plans.hasRunSince(failing.id, DEMO_MAILBOXES[1]!.id, slot.toISOString())).toBe(true);
      }

      // Le faux SDK date ses sauvegardes aux mêmes nuits que les exécutions.
      const handle = createDemoHandle(now, demoMailRuns(plans));
      const mail = await handle.outlook.listSnapshots(DEMO_MAILBOXES[0]!.id);
      const lastMail = Math.max(
        ...own(compliant.id)
          .filter((r) => r.status === 'success')
          .map((r) => r.end),
      );
      expect(mail[0]!.createdAt.getTime()).toBe(lastMail);
      for (const s of mail.slice(0, 3)) expect(atNight(s.createdAt.getTime())).toBe(true);

      // Chaque instantané d'une boîte couverte par un plan de messagerie vient d'une réussite de ce
      // plan, commencée avant et terminée après lui (#730) : « Conservation » ne compte que des
      // points qu'Activités montre (#736). Seules les boîtes sans plan gardent un instantané ancien.
      for (const mailbox of DEMO_MAILBOXES) {
        const snapshots = await handle.outlook.listSnapshots(mailbox.id);
        const covering = plans
          .list()
          .filter(
            (p) =>
              p.dataTypes.includes('mail') &&
              (p.scope === 'all' || p.selection.includes(mailbox.id)),
          );
        if (covering.length === 0) {
          expect(snapshots).toHaveLength(1);
          continue;
        }
        for (const s of snapshots) {
          const at = s.createdAt.getTime();
          const producer = runs.find(
            (r) =>
              covering.some((p) => p.id === r.planId) &&
              r.itemId === mailbox.id &&
              r.status === 'success' &&
              r.start <= at &&
              at <= r.end,
          );
          expect(producer, `${mailbox.id} ${s.createdAt.toISOString()}`).toBeDefined();
        }
      }
      // Seules « Boîtes mail, quotidien » et la réussite de « Boîte direction, quotidien » en ont.
      const mailOf = async (i: number) =>
        (await handle.outlook.listSnapshots(DEMO_MAILBOXES[i]!.id)).length;
      expect(await mailOf(0)).toBeGreaterThan(1);
      expect(await mailOf(1)).toBe(1);
      for (const i of [2, 3, 4]) expect(await mailOf(i)).toBe(1);
    },
  );

  it('crée un instantané mail quand un plan de messagerie réussit ensuite sur la boîte (#730)', async () => {
    const now = CAPTURE;
    const { plans } = await seeded(now);
    const handle = createDemoHandle(now, demoMailRuns(plans));
    const sophie = DEMO_MAILBOXES[2]!.id;
    expect(await handle.outlook.listSnapshots(sophie)).toHaveLength(1);
    const all = plans.create({
      name: 'Messagerie Direction',
      dataTypes: ['mail'],
      scope: 'all',
      selection: [],
      rpoHours: 12,
      rtoHours: null,
      retentionDays: 365,
      gdprJustification: 'Démonstration : données fictives.',
    });
    const started = new Date(now + 41 * MINUTE).toISOString();
    const finished = new Date(now + 42 * MINUTE).toISOString();
    const objects = async (id: string) =>
      ((await handle.outlook.getSnapshotDetail(id)) as { totalObjects: number }).totalObjects;
    // Couverte par un plan, la boîte n'a plus que les points de ses réussites (#736) : aucun.
    expect(await handle.outlook.listSnapshots(sophie)).toHaveLength(0);
    // Une réussite sans point de restauration ne crée rien.
    const empty = plans.startRun(all.id, sophie, new Date(now + 21 * MINUTE).toISOString())!;
    plans.finishRun(empty, 'success', new Date(now + 22 * MINUTE).toISOString(), undefined, {
      noSnapshotReason: 'no_content',
    });
    expect(await handle.outlook.listSnapshots(sophie)).toHaveLength(0);
    const claire = DEMO_MAILBOXES[0]!.id;
    const [before] = await handle.outlook.listSnapshots(claire);
    const run = plans.startRun(all.id, sophie, started)!;
    plans.finishRun(run, 'success', finished);
    const [latest] = await handle.outlook.listSnapshots(sophie);
    expect(latest!.createdAt.toISOString()).toBe(finished);
    expect(await objects(latest!.snapshotId)).toBe(25);
    // Un instantané garde son contenu quand une sauvegarde s'y ajoute.
    const claireRun = plans.startRun(all.id, claire, started)!;
    plans.finishRun(claireRun, 'success', finished);
    const [, older] = await handle.outlook.listSnapshots(claire);
    expect(older!.snapshotId).toBe(before!.snapshotId);
    expect(await objects(older!.snapshotId)).toBe(25);
  });
});
