import {
  NIGHT_WINDOW,
  currentRunSlot,
  nightWindowStart,
  planCompliance,
  scheduleWindowLabel,
} from '@backup365/core';
import { describe, expect, it } from 'vitest';
import { DEMO_MAILBOXES, createDemoHandle, seedDemo } from './demo.js';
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
      const handle = createDemoHandle(now);
      const mail = await handle.outlook.listSnapshots(DEMO_MAILBOXES[0]!.id);
      const lastMail = Math.max(
        ...own(compliant.id)
          .filter((r) => r.status === 'success')
          .map((r) => r.end),
      );
      expect(mail[0]!.createdAt.getTime()).toBe(lastMail);
      for (const s of mail.slice(0, 3)) expect(atNight(s.createdAt.getTime())).toBe(true);
    },
  );
});
