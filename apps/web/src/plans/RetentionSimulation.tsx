import { useEffect, useState } from 'react';
import { dayOf, elements, plural, sizeOf } from '../format.js';
import { ResultList } from '../ui/index.js';
import { isFailed } from './display.js';
import { retentionLabel, type PlanItem } from './model.js';

/** Ce qui dépasse la durée de conservation d'un plan (`GET /api/plans/retention`, issue #79). */
export interface RetentionExcessItem {
  planId: string;
  retentionDays: number;
  cutoff: string;
  snapshots: number;
  items: number;
  bytes: number;
  oldestAt: string | null;
}

export type RetentionState = RetentionExcessItem[] | 'loading' | 'error';

export const RETENTION_TEXT = {
  title: 'Conservation',
  intro:
    'Aucune sauvegarde n’est supprimée. Voici ce qui dépasse aujourd’hui la durée fixée par chaque plan.',
  /** Plan sans point de restauration (« Rien copié ») : rien à compter (#698). */
  nothing: 'Aucune sauvegarde à conserver.',
  loading: 'Calcul de la conservation…',
  error: 'Conservation indisponible : le stockage des sauvegardes ne répond pas.',
} as const;

/** Ce qui dépasse la conservation de chaque plan ; lève si la réponse n'est pas en 2xx. */
export async function fetchRetention(
  fetchFn: typeof fetch = fetch,
): Promise<RetentionExcessItem[]> {
  const res = await fetchFn('/api/plans/retention');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { items: RetentionExcessItem[] }).items;
}

/**
 * « Durée 90 jours : 2 points de restauration (1 élément) antérieurs au 28/08/2026, 1,9 Go. »,
 * ou « Durée 1 an : rien ne la dépasse. »
 */
export function excessLabel(x: RetentionExcessItem): string {
  const head = `Durée ${retentionLabel(x.retentionDays)} : `;
  if (x.snapshots === 0) return `${head}rien ne la dépasse.`;
  const before = x.snapshots < 2 ? 'antérieur' : 'antérieurs';
  return `${head}${plural(x.snapshots, 'point')} de restauration (${elements(x.items)}) ${before} au ${dayOf(x.cutoff)}, ${sizeOf(x.bytes)}.`;
}

/**
 * Plans du tableau, que suit la section : dans la vue « plans en échec » (non vide), ceux en
 * échec seulement (#698).
 */
export function tablePlans(plans: readonly PlanItem[], failedOnly: boolean): readonly PlanItem[] {
  const failed = plans.filter(isFailed);
  return failedOnly && failed.length > 0 ? failed : plans;
}

/**
 * Liste de la conservation, une ligne par plan affiché dans le tableau, sans accès réseau
 * (testable telle quelle). Un plan sans point de restauration n'a rien à conserver (#698).
 */
export function RetentionView({
  state,
  plans,
}: {
  state: RetentionState;
  plans: readonly PlanItem[];
}) {
  const excess = new Map(Array.isArray(state) ? state.map((x) => [x.planId, x]) : []);
  const rows: [string, string][] = Array.isArray(state)
    ? plans.flatMap((p): [string, string][] => {
        if (p.compliance.lastRestorePointAt === null) return [[p.name, RETENTION_TEXT.nothing]];
        const x = excess.get(p.id);
        return x === undefined ? [] : [[p.name, excessLabel(x)]];
      })
    : [];
  return (
    <section aria-labelledby="retention-title" aria-busy={state === 'loading'}>
      <h2 id="retention-title">{RETENTION_TEXT.title}</h2>
      <p>{RETENTION_TEXT.intro}</p>
      {state === 'loading' && <p role="status">{RETENTION_TEXT.loading}</p>}
      {state === 'error' && <p role="status">{RETENTION_TEXT.error}</p>}
      {rows.length > 0 && <ResultList rows={rows} />}
    </section>
  );
}

/**
 * Section « Conservation » de la liste des plans, pour l'administrateur. `plans` : les plans
 * affichés dans le tableau (les seuls plans en échec dans cette vue, #698).
 */
export function RetentionSimulation({ plans }: { plans: readonly PlanItem[] }) {
  const [state, setState] = useState<RetentionState>('loading');
  // Relue quand la liste des plans change (création, modification de la durée, suppression).
  const key = plans.map((p) => `${p.id}:${p.retentionDays}`).join(',');
  useEffect(() => {
    let live = true;
    fetchRetention().then(
      (items) => {
        if (live) setState(items);
      },
      () => {
        if (live) setState('error');
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  if (plans.length === 0) return null;
  return <RetentionView state={state} plans={plans} />;
}
