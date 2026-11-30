import { utcDay, type DataType, type StorageMeasure, type StorageService } from '@backup365/core';
import type { SqliteStorageStore } from './sqlite/sqlite-storage-store.js';

/** Octets d'une catégorie du recensement : versions courantes, anciennes et envois inachevés. */
interface UsageTotals {
  current: { bytes: number };
  noncurrent: { bytes: number };
  incompleteUploads: { bytes: number };
}

/** Recensement du stockage (`getStorageUsage`, SDK 7.3.0) : ce que le bucket occupe réellement. */
export interface StorageUsageResult {
  complete: boolean;
  continuationToken?: string | undefined;
  storedBytes?: number | undefined;
  byWorkload?: Partial<Record<string, UsageTotals>> | undefined;
  byOwner?: readonly { workload: string; ownerId: string; totals?: UsageTotals }[] | undefined;
}

/** Sous-ensemble de `AtlasInstance` lu pour mesurer le stockage : S3 seulement, jamais Graph. */
export interface AtlasStorageMeter {
  getStorageUsage(options: {
    breakdown: 'owner';
    continuationToken?: string;
  }): Promise<StorageUsageResult>;
}

/** Appels repris au plus pour un recensement interrompu (`complete: false`). */
const MAX_RESUMES = 20;

/** Charge du recensement → service affiché ; tout le reste compte dans « Autres données ». */
const SERVICE_OF: Record<string, StorageService> = {
  outlook: 'mail',
  onedrive: 'onedrive',
  sharepoint: 'sharepoint',
};

/** Charge du recensement → type de données d'un plan. */
const DATA_TYPE_OF: Record<string, DataType> = {
  outlook: 'mail',
  contacts: 'contacts',
  calendar: 'calendar',
  onedrive: 'onedrive',
  sharepoint: 'sharepoint',
};

const bytesOf = (t: UsageTotals | undefined): number =>
  t ? t.current.bytes + t.noncurrent.bytes + t.incompleteUploads.bytes : 0;

/** Plan tel que la mesure le lit : ses types de données et ses éléments (boîtes, sites). */
export interface MeasuredPlan {
  id: string;
  dataTypes: readonly DataType[];
  items: readonly string[];
}

/**
 * Mesure du jour d'après un recensement complet. Une source couverte par plusieurs plans compte
 * pour le premier de la liste. Seuls des octets sont gardés : ni boîte, ni site, ni personne.
 */
export function measureOf(
  usage: StorageUsageResult,
  plans: readonly MeasuredPlan[],
  day: string,
): StorageMeasure {
  const byService: Record<StorageService, number> = {
    mail: 0,
    onedrive: 0,
    sharepoint: 0,
    other: 0,
  };
  for (const [workload, totals] of Object.entries(usage.byWorkload ?? {})) {
    byService[SERVICE_OF[workload] ?? 'other'] += bytesOf(totals);
  }
  const sum = Object.values(byService).reduce((a, b) => a + b, 0);
  const total = usage.storedBytes ?? sum;
  // « Autres données » complète jusqu'au total : le tableau « Par service » égale l'occupation.
  byService.other = Math.max(0, total - byService.mail - byService.onedrive - byService.sharepoint);
  const byPlan: Record<string, number> = Object.fromEntries(plans.map((p) => [p.id, 0]));
  const itemsOf = plans.map((p) => new Set(p.items));
  for (const owner of usage.byOwner ?? []) {
    const type = DATA_TYPE_OF[owner.workload];
    if (!type) continue;
    const i = plans.findIndex(
      (p, n) => p.dataTypes.includes(type) && itemsOf[n]!.has(owner.ownerId),
    );
    if (i >= 0) byPlan[plans[i]!.id]! += bytesOf(owner.totals);
  }
  return { day, totalBytes: total, byService, byPlan };
}

export interface StorageMeterOptions {
  store: SqliteStorageStore;
  atlas: AtlasStorageMeter;
  /** Plans et leurs éléments au moment de la mesure ; aucun sans base des plans. */
  plans: () => Promise<MeasuredPlan[]>;
  logger: { error(obj: Record<string, unknown>, msg: string): void };
  now?: () => Date;
  /** Intervalle de vérification : 1 h. */
  tickMs?: number;
}

/**
 * Mesure quotidienne du stockage (issue #659) : à chaque passage, si le jour (UTC) n'a pas encore
 * sa mesure, recense le bucket et l'enregistre. Un échec est retenté au passage suivant.
 */
export class StorageMeter {
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;

  constructor(private readonly options: StorageMeterOptions) {
    this.now = options.now ?? (() => new Date());
  }

  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async run(): Promise<void> {
    const { store, atlas } = this.options;
    const day = utcDay(this.now());
    if (store.latestDay() === day) return;
    let usage = await atlas.getStorageUsage({ breakdown: 'owner' });
    for (let n = 0; !usage.complete && usage.continuationToken && n < MAX_RESUMES; n++) {
      usage = await atlas.getStorageUsage({
        breakdown: 'owner',
        continuationToken: usage.continuationToken,
      });
    }
    // Un recensement partiel sous-estimerait la place occupée : rien n'est enregistré.
    if (!usage.complete)
      throw Object.assign(new Error('recensement incomplet'), { code: 'incomplete' });
    // Plans illisibles : la mesure est gardée sans détail par plan, plutôt que de relister le
    // bucket à chaque passage ; tout va alors à « Autres données ».
    const plans = await this.options.plans().catch((err: unknown) => {
      this.options.logger.error(
        { code: (err as { code?: unknown }).code },
        'mesure du stockage sans détail par plan',
      );
      return [];
    });
    store.saveMeasure(measureOf(usage, plans, day));
  }

  start(): void {
    if (this.timer) return;
    const run = () => {
      this.tick().catch((err: unknown) => {
        // Le code seul : le message du SDK peut citer le bucket.
        this.options.logger.error(
          { code: (err as { code?: unknown }).code },
          'mesure du stockage en échec',
        );
      });
    };
    this.timer = setInterval(run, this.options.tickMs ?? 3_600_000);
    this.timer.unref();
    run();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.ticking?.catch(() => undefined);
  }
}
