import type { ObjectLock } from '@backup365/core';
import { Alert, StatusPill } from '../ui/index.js';

const NBSP = '\xa0';
const daysLabel = (days: number) => `${days}${NBSP}jour${days > 1 ? 's' : ''}`;

/** Textes du verrouillage, en mots du produit : « Object Lock » reste dans la documentation. */
export const OBJECT_LOCK = {
  heading: 'Protection contre l’effacement',
  active: (days: number) =>
    `Chaque sauvegarde est verrouillée pendant ${daysLabel(days)} après son écriture : elle ne peut être ni effacée ni modifiée avant.`,
  compliance: 'Personne ne peut lever ce verrou, pas même un administrateur du stockage.',
  governance:
    'Un compte du stockage muni d’un droit spécial peut encore lever ce verrou : réservez ce droit à très peu de personnes.',
  offTitle: 'Sauvegardes non verrouillées',
  off: 'Le stockage ne verrouille pas les sauvegardes.',
  noRetention:
    'Le stockage sait verrouiller les sauvegardes, mais aucune durée n’est réglée : rien n’est verrouillé.',
  risk: 'Un rançongiciel ou une personne qui obtient l’accès au stockage peut effacer toutes les sauvegardes : l’organisation n’aurait alors plus rien à restaurer.',
  unknownLabel: 'Non vérifié',
  unknown: 'Le verrouillage des sauvegardes n’a pas encore pu être vérifié.',
  /**
   * Renvoi à la documentation, en clair : la console n'écrit aucune adresse distante (CSP, test
   * `delivery.test.ts`) et le guide est livré avec elle, dans `docs/installation.md`.
   */
  doc: 'Pour verrouiller les sauvegardes, l’exploitant du serveur suit le guide d’installation, section «\xa0Sauvegardes inaltérables\xa0» (docs/installation.md).',
  /** Accueil : un plan exige le verrouillage, le stockage ne l'offre pas. */
  requiredTitle: 'Sauvegardes sans protection contre l’effacement',
  required: (names: readonly string[]) =>
    `${names.length > 1 ? 'Les plans' : 'Le plan'} ${names.map((n) => `«${NBSP}${n}${NBSP}»`).join(', ')} ${names.length > 1 ? 'exigent' : 'exige'} des sauvegardes verrouillées, mais le stockage ne les verrouille pas. Les sauvegardes continuent, sans cette protection. Prévenez l’exploitant du serveur.`,
} as const;

/**
 * Plans qui exigent le verrouillage alors que le stockage ne l'offre pas. Rien tant que l'état du
 * stockage est inconnu : on n'avertit pas sur une supposition.
 */
export function unlockedPlans(
  plans: readonly { name: string; requireLock?: boolean }[],
  lock: ObjectLock | null | undefined,
): string[] {
  if (!lock || lock.state === 'active') return [];
  return plans.filter((p) => p.requireLock === true).map((p) => p.name);
}

/**
 * Sous-section du stockage (page Sources, administrateurs) : les sauvegardes sont-elles verrouillées,
 * pour combien de temps, et que risque l'organisation sinon.
 */
export function ObjectLockSection({ lock }: { lock: ObjectLock | null }) {
  return (
    <>
      <h3>{OBJECT_LOCK.heading}</h3>
      {lock?.state === 'active' && (
        <p>
          <StatusPill status="compliant" label="Actif" /> {OBJECT_LOCK.active(lock.days)}{' '}
          {lock.mode === 'compliance' ? OBJECT_LOCK.compliance : OBJECT_LOCK.governance}
        </p>
      )}
      {(lock?.state === 'off' || lock?.state === 'no_retention') && (
        <Alert tone="warning" title={OBJECT_LOCK.offTitle} role="status">
          {lock.state === 'off' ? OBJECT_LOCK.off : OBJECT_LOCK.noRetention} {OBJECT_LOCK.risk}
        </Alert>
      )}
      {lock === null && (
        <p>
          <StatusPill status="pending" label={OBJECT_LOCK.unknownLabel} /> {OBJECT_LOCK.unknown}
        </p>
      )}
      <p className="field-help">{OBJECT_LOCK.doc}</p>
    </>
  );
}
