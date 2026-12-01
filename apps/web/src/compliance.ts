import { requestError } from './apiError.js';
import { dateTimeOf, dayOf, plural } from './format.js';
import { isReasonValid } from './mail.js';
import { failureOf } from './session.js';

/** Ancre de la vue « Conformité » (Réglages, administrateurs). */
export const COMPLIANCE_HASH = '#/conformite';

/** Période des consultations, exports et restaurations : jours UTC inclus, `AAAA-MM-JJ`. */
export interface Period {
  from: string;
  to: string;
}

export type PeriodChoice = 'last12' | 'lastYear' | 'custom';

export interface ComplianceSummary {
  period: Period;
  plans: number;
  missingJustification: { id: string; name: string }[];
  accesses: { consultation: number; export: number; restauration: number };
  /** Entrées sans motif : non demandé par la console, ou attendu mais absent (issue #720). */
  reasons: { notAsked: number; missing: number };
}

export interface DossierFile {
  kind: 'html' | 'plans' | 'accesses';
  name: string;
  type: string;
  content: string;
}

export interface DossierResult {
  generatedAt: string;
  integrity: { ok: boolean; entries: number; brokenAt?: number; sentence: string };
  files: DossierFile[];
}

export const COMPLIANCE_LABELS = {
  view: 'Conformité',
  title: 'Dossier de conformité',
  intro: 'Dossier de conformité : ce qui est sauvegardé, combien de temps, et qui y a accédé.',
  steps: ['Période', 'Motif', 'Vérifier'],
  periodLegend: 'Période des consultations, exports et restaurations',
  periodHelp: 'Les plans de protection sont décrits tels qu’ils sont aujourd’hui.',
  from: 'Du',
  to: 'Au',
  reasonTitle: 'Motif',
  reason: 'Motif de l’export (obligatoire)',
  reasonHelp:
    'Ce motif sera inscrit au journal d’audit et reproduit dans le dossier. N’y saisissez ni donnée personnelle ni nom de fichier.',
  reasonExample: 'Ticket INC-12345 : contrôle annuel DPO',
  checkTitle: 'Vérifier avant de générer',
  loading: 'Préparation du récapitulatif…',
  summaryError: 'Récapitulatif indisponible.',
  noContent: 'Aucun contenu de mail ni de fichier n’est inclus.',
  integrity: 'le contrôle d’intégrité du journal d’audit',
  noPlan: 'Aucun plan de protection n’est configuré. Le dossier ne décrira que les accès.',
  noAccess: 'Aucune consultation, aucun export ni aucune restauration sur cette période.',
  generate: 'Générer le dossier',
  generating: 'Génération en cours…',
  failed:
    'Dossier non généré. Rien n’a été téléchargé. Réessayez, puis prévenez l’exploitant du serveur en indiquant l’heure.',
  unknown: 'Vérifiez le journal d’audit avant de réessayer.',
  html: 'Télécharger le dossier (HTML)',
  plansCsv: 'Plans (CSV)',
  accessCsv: 'Consultations, exports et restaurations (CSV)',
  personal:
    'Ces fichiers contiennent des données personnelles : réservez-les aux personnes habilitées.',
  notKept: 'Ils ne sont pas conservés par la console : téléchargez-les avant de fermer.',
  auditLink: 'Voir dans le journal d’audit',
  close: 'Fermer',
  retry: 'Réessayer',
  seePlan: 'Voir le plan',
  brokenTitle: 'Dossier généré, mais l’intégrité du journal n’est pas démontrée',
  brokenHelp: 'Prévenez l’exploitant du serveur et le délégué à la protection des données.',
} as const;

export const PERIOD_ERRORS = {
  missing: 'Saisissez une date au format jj/mm/aaaa.',
  order: 'La date de fin doit suivre la date de début.',
  reason: 'Saisissez le motif de l’export.',
} as const;

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Les 12 derniers mois jusqu'à aujourd'hui (UTC) : du lendemain du même jour un an plus tôt. */
export function last12Months(now: Date): Period {
  const start = new Date(
    Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate() + 1),
  );
  return { from: iso(start), to: iso(now) };
}

/** L'année civile précédente. */
export const previousYear = (now: Date): Period => {
  const year = now.getUTCFullYear() - 1;
  return { from: `${year}-01-01`, to: `${year}-12-31` };
};

/** Période choisie, ou les erreurs à afficher sous les champs « Du » et « Au ». */
export function periodOf(
  choice: PeriodChoice,
  custom: Period,
  now: Date,
): { period: Period } | { errors: { from?: string; to?: string } } {
  if (choice === 'last12') return { period: last12Months(now) };
  if (choice === 'lastYear') return { period: previousYear(now) };
  const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && dayOf(`${d}T00:00:00Z`) !== '';
  const errors: { from?: string; to?: string } = {};
  if (!valid(custom.from)) errors.from = PERIOD_ERRORS.missing;
  if (!valid(custom.to)) errors.to = PERIOD_ERRORS.missing;
  else if (!errors.from && custom.to < custom.from) errors.to = PERIOD_ERRORS.order;
  return errors.from || errors.to ? { errors } : { period: custom };
}

export const periodSentence = (p: Period): string =>
  `du ${dayOf(`${p.from}T00:00:00Z`)} au ${dayOf(`${p.to}T00:00:00Z`)}`;

export const reasonError = (reason: string): string | undefined =>
  isReasonValid(reason) ? undefined : PERIOD_ERRORS.reason;

export const totalAccesses = (s: ComplianceSummary): number =>
  s.accesses.consultation + s.accesses.export + s.accesses.restauration;

/**
 * Ce que le tableau du dossier montre des auteurs et des motifs : « leur motif » n'est promis
 * que si chaque entrée en a un ; sinon, le nombre d'entrées sans motif et pourquoi (#720).
 */
export function reasonsSentence(s: ComplianceSummary): string {
  const { notAsked, missing } = s.reasons;
  if (notAsked === 0 && missing === 0) return 'avec leur auteur et leur motif';
  const gaps = [
    ...(notAsked > 0 ? [`motif non demandé pour ${notAsked}`] : []),
    ...(missing > 0 ? [`motif absent pour ${missing}`] : []),
  ];
  return `avec leur auteur ; ${gaps.join(', ')}`;
}

/** Lignes du récapitulatif de l'étape « Vérifier ». */
export function summaryLines(s: ComplianceSummary): string[] {
  return [
    `${plural(s.plans, 'plan')} de protection : contenu, durée, justification, stockage, chiffrement`,
    `${plural(totalAccesses(s), 'consultation, export ou restauration', 'consultations, exports et restaurations')}, ${reasonsSentence(s)}`,
    COMPLIANCE_LABELS.integrity,
  ];
}

export const generatedSentence = (at: string): string => {
  const [day, time] = dateTimeOf(at).split(' ');
  return `Dossier généré le ${day} à ${time} UTC`;
};

/** Récapitulatif avant génération ; lève hors 2xx. */
export async function fetchComplianceSummary(
  period: Period,
  fetchFn: typeof fetch = fetch,
): Promise<ComplianceSummary> {
  const query = new URLSearchParams({ from: period.from, to: period.to });
  const res = await fetchFn(`/api/compliance/summary?${query.toString()}`);
  if (!res.ok) throw requestError(res);
  return (await res.json()) as ComplianceSummary;
}

/** Génération : le dossier, un refus du serveur, ou un résultat inconnu (réponse perdue). */
export type GenerateOutcome =
  | { ok: true; value: DossierResult }
  | { ok: false; unknown: false; message: string; requestId?: string }
  | { ok: false; unknown: true };

export async function generateDossier(
  period: Period,
  reason: string,
  fetchFn: typeof fetch = fetch,
): Promise<GenerateOutcome> {
  let res: Response;
  try {
    res = await fetchFn('/api/compliance/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...period, reason }),
    });
  } catch {
    return { ok: false, unknown: true };
  }
  if (res.ok) {
    try {
      return { ok: true, value: (await res.json()) as DossierResult };
    } catch {
      return { ok: false, unknown: true };
    }
  }
  // Une erreur 5xx peut survenir après la trace : le journal dit ce qui a été fait.
  if (res.status >= 500 && res.status !== 503) return { ok: false, unknown: true };
  return { ok: false, unknown: false, ...(await failureOf(res)) };
}
