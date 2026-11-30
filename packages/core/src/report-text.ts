/**
 * Lignes de compteurs du rapport par mail, partagées entre le mail (serveur) et l'aperçu du
 * récapitulatif (Réglages › Rapports par mail) : les deux disent la même chose, au mot près.
 */

/** Compteurs d'un rapport : l'état des plans et les exécutions de la période, rien d'autre. */
export interface ReportCounts {
  plans: { total: number; compliant: number; late: number; failed: number };
  runs: number;
  failures: number;
  /** Taille des données protégées par les exécutions réussies de la période, en octets. */
  volumeBytes: number;
  durationMs: number;
}

/** Espace insécable : une valeur (« 38 min », « 12,4 Go ») ne se coupe jamais en deux lignes. */
const NBSP = ' ';

const number = (value: number, digits = 0): string =>
  value.toLocaleString('fr-FR', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** `12,4 Go`, `830 Mo`, `0 o` : unités décimales, comme le reste de la console. */
export function volumeText(bytes: number): string {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${number(value, unit >= 3 ? 1 : 0)}${NBSP}${units[unit]}`;
}

/** `38 min`, `2 h 05 min`, `moins d'1 min`. */
export function durationText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `moins d’1${NBSP}min`;
  if (minutes < 60) return `${minutes}${NBSP}min`;
  return `${Math.floor(minutes / 60)}${NBSP}h${NBSP}${String(minutes % 60).padStart(2, '0')}${NBSP}min`;
}

const plural = (n: number, one: string, many: string): string => `${n}${NBSP}${n < 2 ? one : many}`;

/** Séparateur des éléments d'une ligne : seul endroit où une ligne peut passer à la ligne. */
export const REPORT_SEPARATOR = ' · ';

/** Les trois lignes de compteurs : état des plans, exécutions et échecs, volume et durée. */
export function reportCountLines(counts: ReportCounts): string[] {
  const { plans } = counts;
  return [
    plans.total === 0
      ? 'Aucun plan de protection : le rapport est vide.'
      : [
          `Plans : ${plans.compliant}${NBSP}à jour`,
          `${plans.late}${NBSP}en retard`,
          `${plans.failed}${NBSP}en échec`,
        ].join(REPORT_SEPARATOR),
    `Exécutions : ${counts.runs}, dont ${plural(counts.failures, 'échec', 'échecs')}`,
    [
      `Volume sauvegardé : ${volumeText(counts.volumeBytes)}`,
      `Durée : ${durationText(counts.durationMs)}`,
    ].join(REPORT_SEPARATOR),
  ];
}
