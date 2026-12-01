import {
  MAX_THRESHOLD_PCT,
  MIN_THRESHOLD_PCT,
  percentText,
  signedBytesText,
  storageBytesText,
  storageDayText,
  type Projection,
  type StorageForecast,
  type StorageLevel,
  type StorageService,
  type StorageSettings,
} from '@backup365/core';
import { requestError } from './apiError.js';

/** Ancre de la page « Stockage » (Sources, administrateurs). */
export const STORAGE_HASH = '#/stockage';

export interface StorageRowView {
  bytes: number;
  change30: number | null;
}

/** Réponse de `GET /api/storage`. */
export interface StorageView {
  settings: StorageSettings;
  forecast: StorageForecast | null;
  measures: { day: string; totalBytes: number }[];
  services: (StorageRowView & { service: StorageService })[];
  /** `bytes` à `null` : plan sans mesure (créé après la dernière), « non mesuré ». */
  plans: (Omit<StorageRowView, 'bytes'> & {
    bytes: number | null;
    planId: string | null;
    name: string | null;
  })[];
  /** Jour de la première mesure tant que les mesures ne remontent pas à 30 jours (#726). */
  changeSince: string | null;
}

/** Réponse de `GET /api/storage/alert` : un opérateur n'a que le niveau. */
export interface StorageAlertView {
  level: Exclude<StorageLevel, 'ok'> | null;
  percent?: number;
  saturation?: Projection | null;
}

export const STORAGE_LABELS = {
  title: 'Stockage',
  intro: 'Place occupée par les sauvegardes.',
  occupation: 'Occupation',
  growth: 'Croissance moyenne',
  saturation: 'Saturation estimée',
  evolution: 'Évolution',
  byService: 'Par service',
  byPlan: 'Par plan de protection',
  dialog: 'Capacité de stockage',
  setCapacity: 'Renseigner la capacité',
  editCapacity: 'Modifier la capacité',
  save: 'Enregistrer',
  cancel: 'Annuler',
  remove: 'Retirer la capacité',
  seeUsage: 'Voir l’occupation du stockage',
  seeTable: 'Voir les mesures en tableau',
  hideTable: 'Masquer les mesures en tableau',
  change30: 'Sur 30 jours',
  retry: 'Réessayer',
  loading: 'Chargement du stockage…',
  empty: 'Aucune mesure pour l’instant. La première sera faite dans les 24 heures.',
  noCapacity: 'Renseignez la capacité pour estimer la date de saturation et être alerté.',
  stable: 'Aucune saturation prévue au rythme actuel.',
  far: 'Dans plus de 2 ans',
  note: 'Estimation d’après les 30 derniers jours. Elle peut changer.',
  fullTitle: 'Stockage plein',
  fullText:
    'Les prochaines sauvegardes risquent d’échouer. Libérez ou ajoutez de l’espace, puis vérifiez la capacité.',
  warningText: 'Prévoyez plus d’espace ou revoyez les durées de conservation des plans.',
  operatorWarning: 'L’espace de sauvegarde est presque plein. Prévenez un administrateur.',
  operatorFull: 'L’espace de sauvegarde est plein. Prévenez un administrateur.',
  loadError: 'Impossible d’afficher le stockage.',
  saveError: 'La capacité n’a pas été enregistrée. Réessayez.',
  capacityError: 'Saisissez un nombre supérieur à 0.',
  thresholdError: `Choisissez un seuil entre ${MIN_THRESHOLD_PCT} et ${MAX_THRESHOLD_PCT} %.`,
  belowUsed: 'Cette capacité est inférieure à la place déjà occupée.',
  saved: 'Capacité enregistrée.',
  capacityField: 'Espace réservé aux sauvegardes',
  capacityHelp: 'Indiquez la place disponible sur votre disque.',
  unit: 'Unité',
  advanced: 'Réglages avancés',
  thresholdField: 'Seuil d’alerte (%)',
  audit: 'Ce changement sera inscrit au journal d’audit.',
  other: 'Autres données',
  total: 'Total',
  unmeasured: 'non mesuré',
} as const;

export const SERVICE_LABELS: Record<StorageService, string> = {
  mail: 'Messagerie',
  onedrive: 'OneDrive',
  sharepoint: 'SharePoint',
  other: STORAGE_LABELS.other,
};

/** Carte « Croissance moyenne » sans estimation : « …estimées à partir du 03/12/2026. » (#726). */
export const estimatesFromText = (day: string): string =>
  `Moyenne quotidienne et saturation estimées à partir du ${storageDayText(day)}.`;

/** Carte « Saturation estimée » sans estimation : « Disponible à partir du 03/12/2026. » */
export const availableText = (day: string): string =>
  `Disponible à partir du ${storageDayText(day)}.`;

/** « +12,6 Go depuis le 27/11/2026 » : variation observée depuis la première mesure. */
export const observedText = (bytes: number, day: string): string =>
  `${signedBytesText(bytes)} depuis le ${storageDayText(day)}`;

/** En-tête de la variation des tableaux : « Depuis le 27/11 » tant qu'il manque 30 jours. */
export const changeHeader = (since: string | null): string =>
  since === null ? STORAGE_LABELS.change30 : `Depuis le ${storageDayText(since).slice(0, 5)}`;

/** Sous « Période » quand l'historique est plus court : « Mesures disponibles depuis le … ». */
export const measuresSinceText = (day: string): string =>
  `Mesures disponibles depuis le ${storageDayText(day)}.`;

/** « Dernière mesure le 27/11/2026. Prévenez l’exploitant du serveur. » */
export const staleText = (day: string): string =>
  `Dernière mesure le ${storageDayText(day)}. Prévenez l’exploitant du serveur.`;

/** « Stockage à 82 % ». */
export const levelTitle = (percent: number): string => `Stockage à ${percentText(percent)}`;

/** « Seuil d’alerte de 80 % dépassé. » */
export const thresholdPassedText = (pct: number): string =>
  `Seuil d’alerte de ${pct}\u00a0% dépassé.`;

/** Date estimée en clair : « 18/07/2027 (230 jours) », « Dans plus de 2 ans », phrase si stable. */
export function projectionText(p: Projection): string {
  if (p.kind === 'date')
    return `${storageDayText(p.day)} (${p.days} ${p.days < 2 ? 'jour' : 'jours'})`;
  if (p.kind === 'far') return STORAGE_LABELS.far;
  if (p.kind === 'stable') return STORAGE_LABELS.stable;
  return 'Capacité atteinte';
}

/** Ligne du seuil sous la date : « Seuil de 80 % : 07/03/2027 » ; rien si l'occupation est stable. */
export function thresholdLine(p: Projection | null, pct: number): string | null {
  const label = `Seuil de ${pct}\u00a0%`;
  if (!p || p.kind === 'stable') return null;
  if (p.kind === 'reached') return `${label} dépassé`;
  if (p.kind === 'far') return `${label} : dans plus de 2 ans`;
  return `${label} : ${storageDayText(p.day)}`;
}

/** Phrase de l'accueil sous « Stockage à 82 % » : la date estimée, si elle existe. */
export function saturationSentence(p: Projection | null | undefined): string {
  if (p?.kind === 'date') return `Saturation estimée le ${storageDayText(p.day)}.`;
  if (p?.kind === 'far') return 'Saturation estimée dans plus de 2 ans.';
  return '';
}

export const UNITS = { Go: 1e9, To: 1e12 } as const;
export type CapacityUnit = keyof typeof UNITS;

/** Saisie de la boîte : le nombre et l'unité, le seuil. */
export interface CapacityInput {
  amount: string;
  unit: CapacityUnit;
  threshold: string;
}

/** Valeur initiale de la boîte d'après les réglages enregistrés. */
export function inputOf(settings: StorageSettings): CapacityInput {
  const bytes = settings.capacityBytes;
  const unit: CapacityUnit = bytes !== null && bytes < 1e12 ? 'Go' : 'To';
  const amount =
    bytes === null ? '' : String(Number((bytes / UNITS[unit]).toFixed(2))).replace('.', ',');
  return { amount, unit, threshold: String(settings.thresholdPct) };
}

/** Lecture de la saisie : les réglages, ou les erreurs à afficher sous chaque champ. */
export function parseCapacity(
  input: CapacityInput,
):
  | { ok: true; settings: { capacityBytes: number; thresholdPct: number } }
  | { ok: false; capacity?: string; threshold?: string } {
  // Chiffres décimaux seulement (ni « 1e20 » ni « 0x50 »), 100 000 unités au plus.
  const decimal = /^\d{1,6}([.,]\d{1,3})?$/u.test(input.amount.trim());
  const amount = Number(input.amount.trim().replace(',', '.'));
  const threshold = Number(input.threshold.trim());
  const errors = {
    ...(!(decimal && amount > 0 && amount <= 100_000) && {
      capacity: STORAGE_LABELS.capacityError,
    }),
    ...(!(
      Number.isInteger(threshold) &&
      threshold >= MIN_THRESHOLD_PCT &&
      threshold <= MAX_THRESHOLD_PCT
    ) && { threshold: STORAGE_LABELS.thresholdError }),
  };
  if (errors.capacity || errors.threshold) return { ok: false, ...errors };
  const capacityBytes = Math.round(amount * UNITS[input.unit]);
  if (capacityBytes < 1) return { ok: false, capacity: STORAGE_LABELS.capacityError };
  return { ok: true, settings: { capacityBytes, thresholdPct: threshold } };
}

/** « En clair : vous serez alerté à partir de 3,20 To occupés (80 % de 4,00 To). » */
export function recapText(capacityBytes: number, thresholdPct: number): string {
  const at = storageBytesText((capacityBytes * thresholdPct) / 100);
  return `En clair : vous serez alerté à partir de ${at} occupés (${thresholdPct}\u00a0% de ${storageBytesText(capacityBytes)}).`;
}

export async function fetchStorage(fetchFn: typeof fetch = fetch): Promise<StorageView> {
  const res = await fetchFn('/api/storage');
  if (!res.ok) throw requestError(res);
  return (await res.json()) as StorageView;
}

export async function fetchStorageAlert(fetchFn: typeof fetch = fetch): Promise<StorageAlertView> {
  const res = await fetchFn('/api/storage/alert');
  if (!res.ok) throw requestError(res);
  return (await res.json()) as StorageAlertView;
}

/** Enregistre la capacité ; `false` en cas d'échec (la saisie est gardée). */
export async function saveStorageSettings(
  settings: StorageSettings,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchFn('/api/storage/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(settings),
  });
  return res.ok;
}
