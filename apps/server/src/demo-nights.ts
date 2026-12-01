import { nextRunAt, type RpoHours } from '@backup365/core';

/**
 * Nuits de la démo (issue #728). Les exécutions semées des plans de nuit tombent dans la fenêtre
 * 22 h – 6 h, heure locale du serveur (ADR 0017), et ne se chevauchent jamais : une seule
 * sauvegarde à la fois par tenant. Le faux SDK date ses instantanés aux mêmes heures.
 *
 * - « Boîte direction, quotidien » passe à ses vrais créneaux (22 h plus un décalage de 0 à 3 h,
 *   puis 4 h plus tard) : le planificateur trouve donc une exécution dans le créneau courant et
 *   ne la relance pas, même si la console démarre la nuit. Ses passages finissent avant 1 h 45.
 * - Les autres plans semés passent ensuite, à heure fixe : le plan des fichiers de 1 h 40 à
 *   1 h 50, puis « Boîtes mail, quotidien » à 1 h 50 (second passage à 5 h 50 après une
 *   interruption).
 *
 * La nuit 0 est la dernière dont le passage de « Boîtes mail, quotidien » est fini à l'instant de
 * démonstration : sa dernière réussite a donc moins de 24 h, à toute heure de démarrage.
 */
export const FILES_PASS = { hour: 1, minute: 40 } as const;
export const FILES_DONE = { hour: 1, minute: 50 } as const;
export const MAIL_PASS = { hour: 1, minute: 50 } as const;
/** Durée du passage de « Boîtes mail, quotidien » la nuit 0 (et la nuit 1). */
export const MAIL_PASS_MINUTES = 3;
/** Écart entre les deux passages d'une nuit (ADR 0017). */
const SECOND_PASS_HOURS = 4;

/** Heure murale `hour:minute` de la nuit `night` (0 : la dernière, 1 : la veille…), en ms. */
export type NightClock = (night: number, at: { hour: number; minute: number }) => number;

export function demoNights(now: number): NightClock {
  const d = new Date(now);
  // Soir (22 h) de la nuit 0 : celle dont le passage des boîtes mail finit au plus tard à `now`.
  const mailEnd = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate(),
    MAIL_PASS.hour,
    MAIL_PASS.minute + MAIL_PASS_MINUTES,
  ).getTime();
  const evening = d.getDate() - (mailEnd <= now ? 1 : 2);
  return (night, { hour, minute }) =>
    new Date(
      d.getFullYear(),
      d.getMonth(),
      evening - night + (hour < 12 ? 1 : 0),
      hour,
      minute,
    ).getTime();
}

/** Second passage d'une nuit : 4 h après le premier. */
export function secondPass(first: number): number {
  return first + SECOND_PASS_HOURS * 3_600_000;
}

/** Historique de « Boîtes mail, quotidien », de la nuit la plus ancienne à la plus récente. */
export const MAIL_NIGHTS: readonly {
  night: number;
  second?: true;
  minutes: number;
  error?: string;
  itemsSaved?: number;
  sourceBytes?: number;
}[] = [
  { night: 4, minutes: 14, itemsSaved: 1284, sourceBytes: 3_435_973_837 },
  { night: 3, minutes: 9, error: 'interrupted' },
  // Le second passage reprend l'élément interrompu au premier (ADR 0017).
  { night: 3, second: true, minutes: 11, itemsSaved: 418, sourceBytes: 3_440_000_000 },
  { night: 2, minutes: 16, itemsSaved: 412, sourceBytes: 3_445_973_837 },
  { night: 1, minutes: MAIL_PASS_MINUTES, itemsSaved: 37, sourceBytes: 3_447_000_000 },
  { night: 0, minutes: MAIL_PASS_MINUTES, itemsSaved: 52, sourceBytes: 3_448_000_000 },
];

/** Fin de la réussite de « Boîtes mail, quotidien » de la nuit `night` (0, 1 ou 2) : un instantané mail. */
export function mailBackupAt(clock: NightClock, night: number): number {
  const run = MAIL_NIGHTS.find((r) => r.night === night && !r.error && !r.second);
  return clock(night, MAIL_PASS) + (run?.minutes ?? MAIL_PASS_MINUTES) * 60_000;
}

/**
 * Passages de « Boîte direction, quotidien » à ses créneaux : réussite la nuit 2, puis deux échecs
 * par nuit (le second passage reprend l'échec du premier). La nuit −1 est celle en cours si la
 * console démarre avant 1 h 53. Seuls les passages commencés à `now` sont rendus ; un passage en
 * cours finit à `now`.
 */
export function directionRuns(
  plan: { id: string; rpoHours: RpoHours },
  clock: NightClock,
  now: number,
): { start: number; end: number; error?: string; itemsSaved?: number; sourceBytes?: number }[] {
  const runs = [];
  for (let night = 2; night >= -1; night--) {
    const first = nextRunAt(plan, new Date(clock(night, { hour: 21, minute: 59 }))).getTime();
    if (night === 2) {
      runs.push({ start: first, minutes: 45, itemsSaved: 7712, sourceBytes: 4_144_643_031 });
    } else {
      runs.push({ start: first, minutes: 3, error: 'backup_errors' });
      runs.push({ start: secondPass(first), minutes: 3, error: 'backup_errors' });
    }
  }
  return runs
    .filter((r) => r.start <= now)
    .map(({ minutes, ...r }) => ({ ...r, end: Math.min(r.start + minutes * 60_000, now) }));
}
