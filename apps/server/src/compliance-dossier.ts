import type { AuditEntry, AuditVerification } from '@backup365/core';
import type { StorageConfig } from './config.js';
import type { StoredPlan } from './sqlite/sqlite-plan-store.js';

/** Ressource d'audit de l'export du dossier de conformité (issue #658). */
export const COMPLIANCE_RESOURCE = 'compliance';

/** Valeur d'une information absente : jamais de valeur supposée. */
export const NOT_SET = 'Non renseigné';

/** Motif d'une action pour laquelle la console ne demande pas de motif (issue #720). */
export const NOT_ASKED = 'Non demandé pour cette action';

/** Ce que la console sait du stockage des sauvegardes. `null` : inconnu. */
export interface ComplianceStorage {
  /** Lieu de stockage en clair (adresse du stockage S3, ou démonstration). */
  location: string | null;
  /** Sauvegardes chiffrées par Atlas (phrase de chiffrement du serveur). */
  encrypted: boolean | null;
}

/**
 * Stockage configuré, décrit sans secret : l'hôte du stockage S3 et sa région. Atlas chiffre
 * toujours les sauvegardes avec la phrase de chiffrement, exigée par la configuration.
 */
export function storageDescription(config: Pick<StorageConfig, 'endpoint' | 'region'>) {
  let host: string | null;
  try {
    host = new URL(config.endpoint).host || null;
  } catch {
    host = null;
  }
  return {
    location: host ? `Stockage S3 ${host} (région ${config.region})` : null,
    encrypted: true,
  } satisfies ComplianceStorage;
}

/** Un plan de protection, tel que le dossier le décrit. */
export interface PlanSheet {
  name: string;
  saved: string;
  frequency: string;
  retention: string;
  justification: string;
  /** Faux : la justification de conservation manque. */
  justified: boolean;
  storage: string;
  encryption: string;
}

export type AccessKind = 'consultation' | 'export' | 'restauration';

export const ACCESS_LABELS: Record<AccessKind, string> = {
  consultation: 'Consultation',
  export: 'Export',
  restauration: 'Restauration',
};

/** Une consultation, un export ou une restauration, réduite aux champs autorisés. */
export interface AccessRow {
  seq: number;
  at: string;
  actor: string;
  kind: AccessKind;
  /** Type, nombre et source (boîte, compte, site) : jamais d'objet, de nom de fichier ni de terme. */
  what: string;
  /** Motif saisi, `NOT_SET` s'il est attendu mais absent, `NOT_ASKED` s'il n'est pas demandé. */
  reason: string;
  /** Faux : la console ne demande pas de motif pour cette action. */
  reasonAsked: boolean;
  hash: string;
}

const WORKLOADS: Record<string, string> = {
  mail: 'Messagerie',
  contacts: 'Contacts',
  calendar: 'Agenda',
  onedrive: 'OneDrive',
  sharepoint: 'SharePoint',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

/** Description d'un plan pour le dossier : chaque champ est choisi et mis en forme ici. */
export function planSheet(plan: StoredPlan, storage: ComplianceStorage): PlanSheet {
  const types = plan.dataTypes.map((t) => WORKLOADS[t] ?? t).join(', ');
  const sources =
    plan.scope === 'all' ? 'toutes les sources' : plural(plan.selection.length, 'source');
  const years = plan.retentionDays % 365 === 0 ? plan.retentionDays / 365 : null;
  const justification = plan.gdprJustification.trim();
  return {
    name: plan.name,
    saved: `${types} · ${sources}`,
    frequency: plan.rpoHours === 24 ? 'Chaque jour' : `Toutes les ${plan.rpoHours} h`,
    retention: years !== null ? plural(years, 'an') : plural(plan.retentionDays, 'jour'),
    justification: justification === '' ? NOT_SET : justification,
    justified: justification !== '',
    storage: storage.location ?? NOT_SET,
    encryption: storage.encrypted === true ? 'Activé (phrase de chiffrement du serveur)' : NOT_SET,
  };
}

/** Actions du journal à lire pour le dossier (les autres n'y figurent jamais). */
export const ACCESS_ACTIONS = ['item.open', 'list.view', 'item.export', 'restore.request'] as const;

/** Source d'une cible `<source>/<reste>` : ce qui précède la première barre. */
const sourceOf = (target: string | undefined): string | null => {
  const source = target?.split('/')[0] ?? '';
  return source === '' || source === '*' ? null : source;
};

/** Motif saisi, après les champs techniques `clé=valeur;` que le serveur place devant. */
function typedReason(reason: string | undefined, prefix: string): string | undefined {
  if (reason === undefined || !reason.startsWith(prefix)) return reason;
  const at = reason.indexOf(';reason=');
  return at < 0 ? undefined : reason.slice(at + ';reason='.length);
}

/** Valeur d'un champ technique `clé=valeur` placé devant le motif. */
function field(reason: string | undefined, key: string): string | null {
  const head = reason?.split(';reason=')[0] ?? '';
  const pair = head.split(';').find((p) => p.startsWith(`${key}=`));
  return pair ? pair.slice(key.length + 1) : null;
}

const SITE_SCOPES: Record<string, string> = {
  item: '1 fichier',
  folder: '1 dossier',
  library: '1 bibliothèque',
  site: 'site entier',
};

const results = (n: number | undefined) => (n === undefined ? '' : ` (${plural(n, 'résultat')})`);
const elements = (n: number | undefined) => (n === undefined ? '' : ` (${plural(n, 'élément')})`);

/** Sans `reason` : la console ne demande pas de motif pour cette action. */
type Described = { kind: AccessKind; what: string } & (
  { asked: true; reason: string | undefined } | { asked?: never; reason?: never }
);

/**
 * Périmètre d'une recherche de mails (search-routes.ts) : `*` toutes les boîtes, `*scope` celles
 * d'un opérateur limité, une boîte indexée, ou rien (filtre sur une boîte non indexée, entrée
 * ancienne). Sans cible, une boîte a été filtrée sans être identifiée : écrire « toutes les
 * boîtes » ferait passer deux recherches différentes pour un doublon (#712).
 */
function searchScope(target: string | undefined): string {
  if (target === '*') return 'toutes les boîtes';
  if (target === '*scope') return 'ses boîtes autorisées';
  return target ? `boîte ${target}` : 'boîte non identifiée';
}

/**
 * Liste autorisée : chaque couple action et ressource retenu est décrit champ par champ. Toute
 * autre entrée (connexion, réglage, consultation du journal) est écartée. Les chemins de fichier,
 * les objets de mail et les critères de recherche ne sont jamais repris.
 */
function describe(e: AuditEntry, sites: ReadonlyMap<string, string>): Described | null {
  const source = sourceOf(e.target);
  const box = source ? `boîte ${source}` : NOT_SET;
  const site = source ? `site ${sites.get(source) ?? source}` : NOT_SET;
  const drive = source ? `OneDrive ${source}` : NOT_SET;
  switch (`${e.action} ${e.resource}`) {
    case 'item.open mail':
      return { kind: 'consultation', what: `1 mail · ${box}` };
    case 'item.open snapshot':
      return { kind: 'consultation', what: '1 sauvegarde (fiche)' };
    case 'item.open onedrive.versions':
      return { kind: 'consultation', what: `Versions d’un fichier · ${drive}` };
    case 'list.view mail.search':
      return {
        kind: 'consultation',
        what: `Recherche de mails${results(e.count)} · ${searchScope(e.target)}`,
      };
    case 'list.view mail.search.all':
      // La cible porte les critères saisis (ADR 0026) : jamais reprise.
      return {
        kind: 'consultation',
        what: `Recherche dans toutes les boîtes${results(e.count)}`,
        reason: e.reason,
        asked: true,
      };
    case 'list.view onedrive.items':
      return { kind: 'consultation', what: `Liste de fichiers${elements(e.count)} · ${drive}` };
    case 'list.view sharepoint.items':
      return { kind: 'consultation', what: `Liste de fichiers${elements(e.count)} · ${site}` };
    case 'list.view sharepoint.scope':
      return { kind: 'consultation', what: `Contenu à restaurer${elements(e.count)} · ${site}` };
    case 'item.export mail':
      return { kind: 'export', what: `1 mail (EML) · ${box}`, reason: e.reason, asked: true };
    case `item.export ${COMPLIANCE_RESOURCE}`:
      return { kind: 'export', what: 'Dossier de conformité', reason: e.reason, asked: true };
    case 'restore.request mail.restore': {
      const to = field(e.reason?.startsWith('from=') ? e.reason : undefined, 'to');
      return {
        kind: 'restauration',
        what: `1 mail · ${box}${to ? ` · vers la boîte ${to}` : ''}`,
        reason: typedReason(e.reason, 'from='),
        asked: true,
      };
    }
    case 'restore.request onedrive.restore':
      return {
        kind: 'restauration',
        what: `1 fichier ou dossier · ${drive}`,
        reason: e.reason,
        asked: true,
      };
    case 'restore.request sharepoint.restore': {
      const scope = SITE_SCOPES[field(e.reason, 'scope') ?? ''] ?? '1 élément';
      return {
        kind: 'restauration',
        what: `${scope} · ${site}`,
        reason: typedReason(e.reason, 'scope='),
        asked: true,
      };
    }
    default:
      return null;
  }
}

/** Ligne du dossier pour une entrée du journal, ou `null` si elle n'en relève pas. */
export function accessRow(
  e: AuditEntry,
  sites: ReadonlyMap<string, string> = new Map(),
): AccessRow | null {
  const d = describe(e, sites);
  if (!d) return null;
  const asked = d.asked === true;
  const reason = d.reason?.trim();
  return {
    seq: e.seq,
    at: e.at,
    actor: e.actor,
    kind: d.kind,
    what: d.what,
    reason: reason ? reason : asked ? NOT_SET : NOT_ASKED,
    reasonAsked: asked,
    hash: e.hash,
  };
}

/** Lignes sans motif : non demandé par la console, ou attendu mais absent (issue #720). */
export interface ReasonGaps {
  notAsked: number;
  missing: number;
}

export function reasonGaps(rows: readonly AccessRow[]): ReasonGaps {
  return {
    notAsked: rows.filter((r) => !r.reasonAsked).length,
    missing: rows.filter((r) => r.reasonAsked && r.reason === NOT_SET).length,
  };
}

export interface AccessTotals {
  consultation: number;
  export: number;
  restauration: number;
}

export function accessTotals(rows: readonly AccessRow[]): AccessTotals {
  const totals: AccessTotals = { consultation: 0, export: 0, restauration: 0 };
  for (const r of rows) totals[r.kind] += 1;
  return totals;
}

/** Période du dossier : jours UTC inclus, `AAAA-MM-JJ`. */
export interface Period {
  from: string;
  to: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Dix ans au plus : au-delà, une saisie est sans doute fautive. */
const MAX_PERIOD_DAYS = 3660;

/** Période valide (dates réelles, début avant fin, dix ans au plus), sinon `null`. */
export function parsePeriod(from: unknown, to: unknown): Period | null {
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  if (!DAY.test(from) || !DAY.test(to)) return null;
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  // `Date.parse` accepte le 31 février : la date relue doit être celle saisie.
  const real = (ms: number, day: string) =>
    !isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
  if (!real(start, from) || !real(end, to) || end < start) return null;
  return (end - start) / 86_400_000 > MAX_PERIOD_DAYS ? null : { from, to };
}

/** Bornes du filtre du journal : début inclus, lendemain du dernier jour exclu. */
export function periodBounds(p: Period): { from: string; to: string } {
  const end = new Date(Date.parse(`${p.to}T00:00:00.000Z`) + 86_400_000);
  return { from: `${p.from}T00:00:00.000Z`, to: end.toISOString() };
}

/** Résultat du contrôle de la chaîne, avec la dernière empreinte lue avant le contrôle. */
export interface Integrity {
  verification: AuditVerification;
  last: { seq: number; hash: string } | null;
}

/** Tout ce que le dossier contient. */
export interface Dossier {
  period: Period;
  generatedAt: string;
  actor: string;
  reason: string;
  demo: boolean;
  plans: PlanSheet[];
  accesses: AccessRow[];
  /** Numéro de la trace `item.export` / `compliance` de cette génération, si retrouvée. */
  trace: number | null;
  integrity: Integrity;
}
