import {
  alignCompliance,
  planCompliance,
  reportCountLines,
  storageReportLine,
  type ReportCounts,
  type StatusRow,
  type StorageForecast,
} from '@backup365/core';
import type { StoredPlan, StoredRun } from './sqlite/sqlite-plan-store.js';
import type { ReportFrequency } from './sqlite/sqlite-report-store.js';

/** Un mail prêt à partir : texte brut, sans pièce jointe. */
export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
}

/**
 * Ce que contient un rapport : les compteurs (mis en forme par `reportCountLines`, comme l'aperçu
 * de Réglages) et l'état de chaque plan, rien d'autre.
 */
export interface ReportSummary extends ReportCounts {
  perPlan: {
    name: string;
    state: 'compliant' | 'late' | 'failed';
    runs: number;
    failures: number;
  }[];
}

const STATE_LABELS = { compliant: 'à jour', late: 'en retard', failed: 'en échec' } as const;

const PERIOD_MS: Record<ReportFrequency, number> = { daily: 86_400_000, weekly: 7 * 86_400_000 };

/** `jj/mm/aaaa hh:mm` en UTC. */
export function utcText(at: Date): string {
  const iso = at.toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
}

/**
 * Compte les plans par état et les exécutions commencées dans la période qui finit à `now`.
 * `rows` (lignes de la page Sources) juge chaque plan comme Plans de protection et État des
 * sources : un plan dont une source couverte est en retard n'est pas « à jour ».
 */
export function summarize(
  plans: readonly StoredPlan[],
  runsOf: (planId: string) => readonly StoredRun[],
  now: Date,
  frequency: ReportFrequency,
  rows?: readonly StatusRow[],
): ReportSummary {
  const since = now.getTime() - PERIOD_MS[frequency];
  const summary: ReportSummary = {
    plans: { total: plans.length, compliant: 0, late: 0, failed: 0 },
    runs: 0,
    failures: 0,
    volumeBytes: 0,
    durationMs: 0,
    perPlan: [],
  };
  for (const plan of plans) {
    const all = runsOf(plan.id);
    const state = alignCompliance(planCompliance(plan.rpoHours, all, now), plan, rows).state;
    summary.plans[state] += 1;
    const inPeriod = all.filter((r) => r.status !== 'running' && Date.parse(r.startedAt) >= since);
    const failures = inPeriod.filter((r) => r.status === 'failed').length;
    summary.runs += inPeriod.length;
    summary.failures += failures;
    // Volume : taille de la dernière sauvegarde réussie de chaque élément, pas la somme des
    // exécutions (un plan horaire compterait 24 fois la même boîte). Liste du plus récent au plus ancien.
    const sized = new Set<string>();
    for (const run of inPeriod) {
      summary.durationMs += run.durationMs ?? 0;
      if (run.status !== 'success' || run.sourceBytes === null || sized.has(run.itemId)) continue;
      sized.add(run.itemId);
      summary.volumeBytes += run.sourceBytes;
    }
    summary.perPlan.push({ name: plan.name, state, runs: inPeriod.length, failures });
  }
  return summary;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n < 2 ? one : many}`;

/**
 * Corps du rapport : identique pour le rapport périodique et pour l'essai. `storage` : occupation
 * du stockage (issue #659), absente sans mesure.
 */
export function reportText(
  summary: ReportSummary,
  now: Date,
  frequency: ReportFrequency,
  storage: StorageForecast | null = null,
): string {
  const period = frequency === 'weekly' ? 'des 7 derniers jours' : 'des dernières 24 heures';
  const lines = [
    `Rapport de sauvegarde backup365 ${period}, arrêté le ${utcText(now)} UTC.`,
    '',
    ...reportCountLines(summary),
    ...(storage ? [storageReportLine(storage)] : []),
  ];
  if (summary.perPlan.length > 0) {
    lines.push('', 'Par plan de protection :');
    for (const p of summary.perPlan) {
      lines.push(
        `- ${p.name} : ${STATE_LABELS[p.state]} · ${plural(p.runs, 'exécution', 'exécutions')} · ${plural(p.failures, 'échec', 'échecs')}`,
      );
    }
  }
  lines.push(
    '',
    'Ce rapport ne contient que des compteurs, des durées et l’état des plans.',
    'Le détail est dans la console, page Activités.',
  );
  return lines.join('\n');
}

export function reportSubject(frequency: ReportFrequency): string {
  return `backup365 : rapport ${frequency === 'weekly' ? 'de la semaine' : 'du jour'}`;
}

/** Alerte d'échec : le nom du plan et le nombre d'éléments, jamais l'élément lui-même. */
export function alertMessage(
  failed: readonly { planName: string; startedAt: string; finishedAt: string | null }[],
  to: string[],
): MailMessage {
  const byPlan = new Map<string, number>();
  for (const run of failed) byPlan.set(run.planName, (byPlan.get(run.planName) ?? 0) + 1);
  const latestMs = Math.max(...failed.map((r) => Date.parse(r.finishedAt ?? r.startedAt)));
  const when = Number.isFinite(latestMs) ? ` (dernier à ${utcText(new Date(latestMs))} UTC)` : '';
  const lines = [
    `${plural(failed.length, 'élément en échec', 'éléments en échec')} de sauvegarde${when}.`,
    '',
    ...[...byPlan].map(
      ([name, n]) => `- ${name} : ${plural(n, 'élément en échec', 'éléments en échec')}`,
    ),
    '',
    'La cause est affichée dans la console, page Activités.',
  ];
  const [first] = byPlan.keys();
  return {
    to,
    subject:
      byPlan.size === 1
        ? `backup365 : échec du plan « ${first} »`
        : 'backup365 : échecs de sauvegarde',
    text: lines.join('\n'),
  };
}
