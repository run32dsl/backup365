/**
 * Occupation du stockage des sauvegardes (issue #659) : mesures quotidiennes, croissance moyenne
 * et dates estimées. Mêmes règles pour la page « Stockage », l'accueil et le rapport par mail.
 */

/** Services distingués dans les mesures ; `other` : contacts, agenda, Teams, métadonnées. */
export const STORAGE_SERVICES = ['mail', 'onedrive', 'sharepoint', 'other'] as const;
export type StorageService = (typeof STORAGE_SERVICES)[number];

/** Une mesure par jour : la place occupée, au total, par service et par plan. */
export interface StorageMeasure {
  /** Jour de la mesure (UTC), `AAAA-MM-JJ`. */
  day: string;
  totalBytes: number;
  byService: Record<StorageService, number>;
  /**
   * Octets par plan de protection (identifiant). Une source couverte par deux plans compte pour
   * le premier : la somme ne dépasse jamais le total, le reste va à « Autres données ».
   */
  byPlan: Record<string, number>;
}

/** Réglages de l'administrateur : capacité réservée aux sauvegardes (`null` : non renseignée), seuil. */
export interface StorageSettings {
  capacityBytes: number | null;
  thresholdPct: number;
}

/** Mesures conservées : 91 jours, de quoi tracer 90 jours d'évolution. */
export const MEASURE_RETENTION_DAYS = 91;
/** Mesures nécessaires pour estimer une tendance. */
export const MIN_TREND_MEASURES = 7;
/** Les dates estimées se fondent toujours sur les 30 derniers jours. */
export const FORECAST_WINDOW_DAYS = 30;
/** Au-delà de 2 ans, aucune date précise. */
export const FAR_DAYS = 730;
/** Une mesure de plus de 2 jours est ancienne. */
export const STALE_DAYS = 2;
export const DEFAULT_THRESHOLD_PCT = 80;
export const MIN_THRESHOLD_PCT = 50;
export const MAX_THRESHOLD_PCT = 95;
export const DEFAULT_STORAGE_SETTINGS: StorageSettings = {
  capacityBytes: null,
  thresholdPct: DEFAULT_THRESHOLD_PCT,
};

const DAY_MS = 86_400_000;

/** Numéro du jour `AAAA-MM-JJ` (jours depuis le 01/01/1970, UTC). */
export const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** Jour `AAAA-MM-JJ` d'un numéro de jour. */
export const dayOfNumber = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** Jour UTC d'un instant. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** Mesures triées du plus ancien au plus récent, réduites aux `days` jours qui précèdent la dernière. */
export function measuresWithin<T extends { day: string }>(
  measures: readonly T[],
  days: number,
): T[] {
  const sorted = [...measures].sort((a, b) => a.day.localeCompare(b.day));
  const last = sorted.at(-1);
  if (!last) return [];
  const from = dayNumber(last.day) - days;
  return sorted.filter((m) => dayNumber(m.day) >= from);
}

/**
 * Croissance par jour, en octets : pente des moindres carrés sur les mesures datées. `null` sous
 * `MIN_TREND_MEASURES` mesures.
 */
export function growthPerDay(points: readonly { day: string; bytes: number }[]): number | null {
  if (points.length < MIN_TREND_MEASURES) return null;
  const xs = points.map((p) => dayNumber(p.day));
  const mx = xs.reduce((a, x) => a + x, 0) / xs.length;
  const my = points.reduce((a, p) => a + p.bytes, 0) / points.length;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => {
    const dx = xs[i]! - mx;
    num += dx * (p.bytes - my);
    den += dx * dx;
  });
  return den === 0 ? null : num / den;
}

/**
 * Date à laquelle `target` octets seront atteints : `reached` déjà atteint, `stable` occupation
 * stable ou en baisse, `far` au-delà de 2 ans, sinon le jour et le nombre de jours.
 */
export type Projection =
  | { kind: 'date'; day: string; days: number }
  | { kind: 'reached' }
  | { kind: 'stable' }
  | { kind: 'far' };

/** Reste à remplir ÷ croissance par jour, arrondi au jour supérieur, compté depuis `fromDay`. */
export function project(
  fromDay: string,
  usedBytes: number,
  targetBytes: number,
  growth: number,
): Projection {
  if (usedBytes >= targetBytes) return { kind: 'reached' };
  if (growth <= 0) return { kind: 'stable' };
  const days = Math.ceil((targetBytes - usedBytes) / growth);
  if (days > FAR_DAYS) return { kind: 'far' };
  return { kind: 'date', day: dayOfNumber(dayNumber(fromDay) + days), days };
}

/** `ok` sous le seuil, `warning` au seuil, `full` à 100 % ou plus. */
export type StorageLevel = 'ok' | 'warning' | 'full';

export interface StorageForecast {
  /** Jour de la dernière mesure. */
  measuredDay: string;
  usedBytes: number;
  capacityBytes: number | null;
  thresholdPct: number;
  /** Part occupée, en pour cent (non arrondie) ; `null` sans capacité. */
  percent: number | null;
  /** `null` sans capacité : ni pourcentage, ni seuil, ni alerte. */
  level: StorageLevel | null;
  /** Croissance par jour sur 30 et 90 jours ; `null` sous 7 mesures. */
  growth30: number | null;
  growth90: number | null;
  /** Jour où l'estimation sera possible, tant qu'il manque des mesures ; sinon `null`. */
  availableFrom: string | null;
  /** Saturation et seuil (30 derniers jours) ; `null` sans capacité ou sans estimation. */
  saturation: Projection | null;
  threshold: Projection | null;
  /** La dernière mesure a plus de 2 jours. */
  stale: boolean;
}

/** Niveau d'alerte d'une part occupée. */
export function levelOf(percent: number, thresholdPct: number): StorageLevel {
  if (percent >= 100) return 'full';
  return percent >= thresholdPct ? 'warning' : 'ok';
}

/** Prévision d'après les mesures et les réglages ; `null` tant qu'aucune mesure n'existe. */
export function storageForecast(
  measures: readonly StorageMeasure[],
  settings: StorageSettings,
  today: string,
): StorageForecast | null {
  const recent = measuresWithin(measures, FORECAST_WINDOW_DAYS);
  const last = recent.at(-1);
  if (!last) return null;
  const points = (list: readonly StorageMeasure[]) =>
    list.map((m) => ({ day: m.day, bytes: m.totalBytes }));
  const growth30 = growthPerDay(points(recent));
  const growth90 = growthPerDay(points(measuresWithin(measures, 90)));
  const availableFrom =
    growth30 === null
      ? dayOfNumber(dayNumber(last.day) + MIN_TREND_MEASURES - Math.min(recent.length, 6))
      : null;
  const capacity = settings.capacityBytes;
  const percent = capacity === null ? null : (last.totalBytes / capacity) * 100;
  const projection = (target: number) =>
    growth30 === null ? null : project(last.day, last.totalBytes, target, growth30);
  return {
    measuredDay: last.day,
    usedBytes: last.totalBytes,
    capacityBytes: capacity,
    thresholdPct: settings.thresholdPct,
    percent,
    level: percent === null ? null : levelOf(percent, settings.thresholdPct),
    growth30,
    growth90,
    availableFrom,
    saturation: capacity === null ? null : projection(capacity),
    threshold: capacity === null ? null : projection((capacity * settings.thresholdPct) / 100),
    stale: dayNumber(today) - dayNumber(last.day) > STALE_DAYS,
  };
}

/** Une ligne des tableaux « Par service » et « Par plan » : volume et variation sur 30 jours. */
export interface StorageRow {
  bytes: number;
  /**
   * Variation depuis la plus ancienne mesure des 30 derniers jours (la première de toutes tant
   * qu'elles ne remontent pas à 30 jours) ; absent de cette mesure, on part de 0. `null` : ligne
   * non mesurée.
   */
  change30: number | null;
}

/** Ligne d'un plan : `bytes` vaut `null` tant que le plan n'a pas de mesure (« non mesuré »). */
export interface PlanStorageRow extends Omit<StorageRow, 'bytes'> {
  bytes: number | null;
}

/**
 * Volumes par service et par plan d'après la dernière mesure, les plans dans l'ordre de `plans`.
 * Un plan absent de la dernière mesure (créé depuis) garde sa ligne, au volume inconnu (`null`),
 * et ne compte pas dans « Autres données ». Les plans inconnus (supprimés) rejoignent « Autres
 * données » (`planId: null`), qui reçoit aussi ce qu'aucun plan ne couvre. Tant que les mesures
 * ne remontent pas à 30 jours, la variation part de la première, dont `changeSince` donne le jour
 * (« Depuis le 27/11 », #726) ; ensuite `changeSince` vaut `null` (« Sur 30 jours »).
 */
export function storageBreakdown(
  measures: readonly StorageMeasure[],
  plans: readonly { id: string; name: string }[],
): {
  services: (StorageRow & { service: StorageService })[];
  plans: (PlanStorageRow & { planId: string | null; name: string | null })[];
  /** Jour de la première mesure tant que les mesures ne remontent pas à 30 jours ; sinon `null`. */
  changeSince: string | null;
} {
  const recent = measuresWithin(measures, FORECAST_WINDOW_DAYS);
  const first = recent[0];
  const last = recent.at(-1);
  if (!first || !last) return { services: [], plans: [], changeSince: null };
  // Mesures trop récentes : la variation part de la première, et l'en-tête le dit (#726).
  const earliest = Math.min(...measures.map((m) => dayNumber(m.day)));
  const full = earliest <= dayNumber(last.day) - FORECAST_WINDOW_DAYS;
  // Absent de la mesure de départ (plan créé depuis) : il n'occupait rien, il part de 0.
  const change = (now: number, before: number | undefined) => now - (before ?? 0);
  const services = STORAGE_SERVICES.map((service) => ({
    service,
    bytes: last.byService[service] ?? 0,
    change30: change(last.byService[service] ?? 0, first.byService[service]),
  }));
  const known = plans.filter((p) => last.byPlan[p.id] !== undefined);
  const others = (m: StorageMeasure) =>
    Math.max(0, m.totalBytes - known.reduce((a, p) => a + (m.byPlan[p.id] ?? 0), 0));
  return {
    services,
    plans: [
      ...plans.map((p) => {
        const bytes = last.byPlan[p.id];
        return {
          planId: p.id,
          name: p.name,
          bytes: bytes ?? null,
          change30: bytes === undefined ? null : change(bytes, first.byPlan[p.id]),
        };
      }),
      {
        planId: null,
        name: null,
        bytes: others(last),
        change30: change(others(last), others(first)),
      },
    ],
    changeSince: full ? null : first.day,
  };
}

const NBSP = '\u00a0';

const decimal = (value: number, digits: number): string =>
  value.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** `2,62 To`, `940 Go`, `4,5 Go`, `830 Mo` : unités décimales, deux chiffres après la virgule en To. */
export function storageBytesText(bytes: number): string {
  const abs = Math.abs(bytes);
  if (abs >= 1e12) return `${decimal(bytes / 1e12, 2)}${NBSP}To`;
  if (abs >= 1e10) return `${decimal(bytes / 1e9, 0)}${NBSP}Go`;
  if (abs >= 1e9) {
    const go = (bytes / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
    return `${go}${NBSP}Go`;
  }
  return `${decimal(bytes / 1e6, 0)}${NBSP}Mo`;
}

/**
 * `+180 Go`, `+12,6 Go`, `-5 Go`, `+0 Mo` : une variation garde une décimale sous 100 Go, sinon
 * « +13 Go » cacherait l'écart entre deux mesures proches (#726).
 */
export function signedBytesText(bytes: number): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '+';
  if (abs >= 1e10 && abs < 1e11) {
    const go = (abs / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
    return `${sign}${go}${NBSP}Go`;
  }
  return `${sign}${storageBytesText(abs)}`;
}

/** `+6 Go/jour` (au Go près), `+450 Mo/jour` sous 1 Go. */
export function growthText(bytesPerDay: number): string {
  const abs = Math.abs(bytesPerDay);
  const sign = bytesPerDay < 0 ? '-' : '+';
  const value =
    abs >= 1e9 ? `${decimal(abs / 1e9, 0)}${NBSP}Go` : `${decimal(abs / 1e6, 0)}${NBSP}Mo`;
  return `${sign}${value}/jour`;
}

/** `82 %`, arrondi à l'unité la plus proche, sans jamais dire 100 % avant d'y être (99,6 → 99). */
export const percentText = (percent: number): string =>
  `${percent >= 100 ? Math.round(percent) : Math.min(99, Math.round(percent))}${NBSP}%`;

/** `18/07/2027` d'un jour `AAAA-MM-JJ`. */
export const storageDayText = (day: string): string =>
  `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

/**
 * Ligne « Stockage » du rapport par mail : occupation, seuil et date estimée ; sans capacité, la
 * place occupée seule. `⚠` au seuil.
 */
export function storageReportLine(f: StorageForecast): string {
  const used = storageBytesText(f.usedBytes);
  if (f.capacityBytes === null || f.percent === null) return `Stockage : ${used} occupés`;
  const parts = [
    `Stockage : ${f.level === 'ok' ? '' : '⚠ '}${percentText(f.percent)} (${used} sur ${storageBytesText(f.capacityBytes)})`,
    `seuil ${f.thresholdPct}${NBSP}%`,
  ];
  const s = f.saturation;
  if (s?.kind === 'date') parts.push(`saturation le ${storageDayText(s.day)}`);
  else if (s?.kind === 'far') parts.push('saturation dans plus de 2 ans');
  else if (s?.kind === 'stable') parts.push('aucune saturation prévue');
  return parts.join(' · ');
}
