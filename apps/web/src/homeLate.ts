import { effectiveState } from '@backup365/core';
import { dateTimeOf, quoted, workloadLabel } from './format.js';
import type { Overview } from './overview.js';
import { coversSource, serviceOf, type PlanItem, type SourcesReport } from './plans.js';

/**
 * Plans qui couvrent la seule sauvegarde en retard, lus sur le rapport d'État des sources (#702) ;
 * vide si plusieurs sauvegardes sont en retard ou si la source n'y figure pas.
 */
export function latePlanNames(
  late: Overview['lateBackups'],
  plans: readonly PlanItem[],
  sources: SourcesReport | null | undefined,
): string[] {
  const [first] = late;
  if (late.length !== 1 || !first) return [];
  // `lateBackups` ne porte que le nom : une seule ligne en retard de ce nom, sinon aucun plan nommé.
  const rows = (sources?.rows ?? []).filter(
    (r) =>
      r.displayName === first.name && serviceOf(r) === first.service && effectiveState(r) !== 'ok',
  );
  const [row] = rows;
  return row && rows.length === 1
    ? plans.filter((p) => coversSource(p, row)).map((p) => p.name)
    : [];
}

/**
 * Phrase du retard : une sauvegarde est nommée, avec le plan qui la couvre (`planNames`, #702) ;
 * plusieurs sont résumées par service.
 */
export function lateMessage(
  late: Overview['lateBackups'],
  planNames: readonly string[] = [],
): string {
  const [first] = late;
  if (!first) return '';
  if (late.length === 1) {
    const at = dateTimeOf(first.lastSnapshotAt);
    const plan =
      planNames.length === 0
        ? ''
        : ` (${planNames.length === 1 ? 'plan' : 'plans'} ${planNames.map(quoted).join(', ')})`;
    return `1 sauvegarde en retard : ${workloadLabel(first.service)}, ${first.name}${plan}${at && `, dernière réussite le ${at} UTC`}.`;
  }
  const services = (['mail', 'onedrive', 'sharepoint'] as const)
    .filter((s) => late.some((l) => l.service === s))
    .map(workloadLabel);
  return `${late.length} sauvegardes en retard (${services.join(', ')}).`;
}
