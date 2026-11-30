import {
  alignCompliance,
  planCompliance,
  storageReportLine,
  type StatusRow,
  type StorageForecast,
} from '@backup365/core';
import type { SqlitePlanStore, StoredPlan } from './sqlite/sqlite-plan-store.js';
import type { SqliteWebhookStore, WebhookSettings } from './sqlite/sqlite-webhook-store.js';
import type { AttemptOutcome, WebhookEvent, WebhookPayload, WebhookSender } from './webhook.js';

/** Exécutions relues pour un passage (comme les alertes par mail). */
const RUNS_LIMIT = 500;
/** Exécutions relues par plan pour juger son retard. */
const RUNS_PER_PLAN = 50;
const TEST_INTERVAL_MS = 30_000;

export interface WebhookServiceOptions {
  store: SqliteWebhookStore;
  plans: SqlitePlanStore;
  sender: WebhookSender;
  /** Tenant Microsoft 365 sauvegardé ; `null` s'il n'est pas configuré. */
  tenant: string | null;
  /** Lignes de la page Sources : le retard se juge comme sur Plans de protection. */
  rows?: () => Promise<StatusRow[] | undefined>;
  /** Prévision du stockage (issue #659) : `storage.threshold` au passage du seuil. */
  storage?: () => StorageForecast | null;
  logger: { error(obj: Record<string, unknown>, msg: string): void };
  now?: () => Date;
  tickMs?: number;
}

/** Démo : une adresse fictive et un secret public, pour les captures ; rien ne part sur le réseau. */
export function seedDemoWebhook(store: SqliteWebhookStore, now: number): void {
  if (store.settings().url !== null) return;
  store.save(
    'https://supervision.exemple.invalid/backup365',
    'secret-de-demonstration',
    new Date(now).toISOString(),
  );
}

const plural = (n: number, one: string, many: string): string => `${n} ${n < 2 ? one : many}`;

/**
 * Webhook de supervision (issue #655) : un passage par minute, indépendant du planificateur, relève
 * les échecs nouveaux et les plans passés en retard, et confie chaque message à l'envoi en
 * arrière-plan. Une sauvegarde n'attend jamais le webhook.
 */
export class WebhookService {
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private lastTestMs = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: WebhookServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  settings(): WebhookSettings {
    return this.options.store.settings();
  }

  save(url: string | null, secret: string | undefined): void {
    this.options.store.save(url, secret, this.now().toISOString());
  }

  private payload(
    event: WebhookEvent,
    plan: StoredPlan | null,
    text: string,
    at = this.now().toISOString(),
  ): WebhookPayload {
    return {
      version: 1,
      event,
      at,
      tenant: this.options.tenant,
      plan: plan && { id: plan.id, name: plan.name },
      workloads: plan ? [...plan.dataTypes] : [],
      text,
    };
  }

  /** Un essai toutes les 30 s au plus. */
  testAllowed(): boolean {
    const now = this.now().getTime();
    if (now - this.lastTestMs < TEST_INTERVAL_MS) return false;
    this.lastTestMs = now;
    return true;
  }

  /** « Envoyer un essai » : un seul envoi, attendu, vers l'adresse enregistrée. */
  async sendTest(): Promise<AttemptOutcome | null> {
    const target = this.options.store.target();
    if (!target) return null;
    const text = 'Message d’essai de backup365 : la supervision reçoit bien les alertes.';
    return this.options.sender.attempt(target, this.payload('test', null, text));
  }

  /** Un passage. Jamais deux en même temps. */
  tick(): Promise<void> {
    this.ticking ??= this.runTick().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async runTick(): Promise<void> {
    const { store, plans, sender } = this.options;
    const target = store.target();
    if (!target) return;
    const cursor = store.cursor();
    const byId = new Map(plans.list().map((p) => [p.id, p]));

    // Échecs terminés depuis le dernier signalé (interruptions comprises) : un message par plan.
    const failed = [
      ...plans.listRecentRuns({ result: 'failed', limit: RUNS_LIMIT }),
      ...plans.listRecentRuns({ result: 'interrupted', limit: RUNS_LIMIT }),
    ].filter((r) => r.finishedAt !== null && r.finishedAt > cursor.lastFailureAt);
    if (failed.length > 0) {
      const perPlan = new Map<string, { count: number; at: string }>();
      for (const run of failed) {
        const seen = perPlan.get(run.planId);
        const at = run.finishedAt!;
        perPlan.set(run.planId, {
          count: (seen?.count ?? 0) + 1,
          at: seen && seen.at > at ? seen.at : at,
        });
      }
      for (const [planId, { count, at }] of perPlan) {
        const plan = byId.get(planId);
        if (!plan) continue;
        const text = `Sauvegarde en échec pour le plan « ${plan.name} » : ${plural(count, 'élément', 'éléments')} en échec. La cause est affichée dans la console, page Activités.`;
        sender.deliver(target, this.payload('backup.failed', plan, text, at));
      }
      store.markFailures(failed.reduce((a, r) => (r.finishedAt! > a ? r.finishedAt! : a), ''));
    }

    // Plans passés en retard depuis le dernier passage ; le premier relevé n'envoie rien. Un plan
    // créé depuis moins que son objectif n'a pas encore eu le temps de sauvegarder : pas de retard.
    const now = this.now();
    const rows = await this.options.rows?.();
    const late = [...byId.values()].filter(
      (plan) =>
        now.getTime() - Date.parse(plan.createdAt) >= plan.rpoHours * 3_600_000 &&
        alignCompliance(
          planCompliance(plan.rpoHours, plans.listRuns(plan.id, RUNS_PER_PLAN), now),
          plan,
          rows,
        ).state === 'late',
    );
    if (cursor.latePlans !== null) {
      const known = new Set(cursor.latePlans);
      for (const plan of late.filter((p) => !known.has(p.id))) {
        const text = `Sauvegarde en retard pour le plan « ${plan.name} » : aucune sauvegarde réussie depuis plus de ${plan.rpoHours} h.`;
        sender.deliver(target, this.payload('backup.late', plan, text, now.toISOString()));
      }
    }
    store.markLate(late.map((p) => p.id));

    // Stockage au seuil (issue #659) : un message au passage du seuil, puis plus rien tant qu'il
    // n'est pas redescendu dessous. Sans capacité renseignée, aucun seuil : rien ne change.
    const forecast = this.options.storage?.();
    if (forecast && forecast.level !== null) {
      const alert = forecast.level !== 'ok';
      if (alert && cursor.storageAlert === false) {
        const text = `Seuil d’alerte du stockage atteint. ${storageReportLine(forecast)}.`;
        sender.deliver(target, this.payload('storage.threshold', null, text, now.toISOString()));
      }
      store.markStorage(alert);
    }
  }

  start(): void {
    if (this.timer) return;
    const run = () => {
      this.tick().catch((err: unknown) => {
        this.options.logger.error(
          { code: (err as { code?: unknown }).code },
          'webhook de supervision : passage en échec',
        );
      });
    };
    this.timer = setInterval(run, this.options.tickMs ?? 60_000);
    this.timer.unref();
    run();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.options.sender.stop();
    await this.ticking;
  }
}
