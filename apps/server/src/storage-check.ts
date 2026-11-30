import type { ConditionalWrites, ObjectLock } from '@backup365/core';

/**
 * Sous-ensemble de `AtlasInstance.checkStorage()` (SDK 7.3.0) lu par la console : la sonde
 * d'écritures conditionnelles et le verrouillage des objets (Object Lock, issue #652). Interroge S3
 * seulement, jamais Graph ; la sonde écrit puis supprime un objet jetable dans le bucket.
 */
export interface AtlasStorageChecker {
  checkStorage(): Promise<{
    conditionalWrites: { support: string };
    objectLockEnabled?: boolean;
    defaultRetention?:
      { mode: string; days?: number | undefined; years?: number | undefined } | undefined;
  }>;
}

/** Ce que la console retient d'une vérification du stockage. */
export interface StorageState {
  conditionalWrites: ConditionalWrites;
  /** `null` : inconnu (pas encore de bucket, ou SDK sans cette information). */
  objectLock: ObjectLock | null;
}

/** Durée de validité d'un résultat : 1 h. La sonde écrit dans le bucket, elle n'est pas rejouée à chaque page. */
export const STORAGE_CHECK_TTL_MS = 3_600_000;
/** Durée pendant laquelle un échec est gardé : 5 min, pour ne pas sonder à chaque chargement. */
export const STORAGE_CHECK_FAILURE_TTL_MS = 300_000;
/** Délai maximal d'une sonde : au-delà, la page Sources est servie avec un résultat inconnu. */
export const STORAGE_CHECK_TIMEOUT_MS = 10_000;

export interface StorageCheckOptions {
  ttlMs?: number;
  failureTtlMs?: number;
  timeoutMs?: number;
  /** Horloge, injectable pour les tests. */
  now?: () => number;
}

const SUPPORT: readonly ConditionalWrites[] = ['supported', 'ignored', 'not_probed'];

type CheckResult = Awaited<ReturnType<AtlasStorageChecker['checkStorage']>>;

/**
 * Verrouillage d'après le résultat du SDK. Une rétention exprimée en années compte 365 jours par
 * an. Un bucket absent se lit comme un bucket sans Object Lock : tant que la sonde n'a pas pu
 * écrire (`not_probed`), « pas de verrouillage » reste donc un état inconnu.
 */
export function objectLockOf(result: CheckResult, support: ConditionalWrites): ObjectLock | null {
  if (result.objectLockEnabled === undefined) return null;
  if (!result.objectLockEnabled) return support === 'not_probed' ? null : { state: 'off' };
  const retention = result.defaultRetention;
  const days = (retention?.days ?? 0) + (retention?.years ?? 0) * 365;
  const mode =
    retention?.mode === 'COMPLIANCE'
      ? 'compliance'
      : retention?.mode === 'GOVERNANCE'
        ? 'governance'
        : null;
  if (mode === null || !Number.isSafeInteger(days) || days <= 0) return { state: 'no_retention' };
  return { state: 'active', days, mode };
}

/**
 * Le stockage refuse-t-il les écritures conditionnelles dont dépend le bail par propriétaire du
 * SDK (docs/adr/0019 ; en 7.3.0, Atlas refuse d'écrire sinon), et verrouille-t-il les sauvegardes
 * (#652) ? Résultat gardé `ttlMs`, échec (`null`) gardé `failureTtlMs` ; les appels simultanés
 * partagent la même sonde, bornée à `timeoutMs`. Le nom du bucket et le détail du SDK ne sont pas
 * retenus.
 */
export class StorageCheck {
  private cached: { value: Promise<StorageState | null>; expiresAt: number } | undefined;
  private readonly ttlMs: number;
  private readonly failureTtlMs: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(
    private readonly checker: AtlasStorageChecker,
    options: StorageCheckOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? STORAGE_CHECK_TTL_MS;
    this.failureTtlMs = options.failureTtlMs ?? STORAGE_CHECK_FAILURE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? STORAGE_CHECK_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  async conditionalWrites(): Promise<ConditionalWrites | null> {
    return (await this.state())?.conditionalWrites ?? null;
  }

  /** Les deux résultats de la même vérification ; `null` si elle a échoué. */
  state(): Promise<StorageState | null> {
    if (this.cached && this.now() < this.cached.expiresAt) return this.cached.value;
    const entry = { value: this.probe(), expiresAt: Number.POSITIVE_INFINITY };
    this.cached = entry;
    void entry.value.then((value) => {
      // Un stockage bloqué suspend les restaurations (#614) : revérifié aussi vite qu'un échec,
      // pour qu'une correction les rende sans attendre l'heure.
      const short = value === null || value.conditionalWrites === 'ignored';
      entry.expiresAt = this.now() + (short ? this.failureTtlMs : this.ttlMs);
    });
    return entry.value;
  }

  private async probe(): Promise<StorageState | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.timeoutMs);
    });
    try {
      const state = this.checker.checkStorage().then((result): StorageState | null => {
        const support = SUPPORT.find((s) => s === result.conditionalWrites.support);
        return support
          ? { conditionalWrites: support, objectLock: objectLockOf(result, support) }
          : null;
      });
      return await Promise.race([state.catch(() => null), timeout]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
