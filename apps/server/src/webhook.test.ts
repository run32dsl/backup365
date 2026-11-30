import { createHmac, timingSafeEqual } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PlanScheduler } from './plan-scheduler.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { SqliteWebhookStore } from './sqlite/sqlite-webhook-store.js';
import {
  SIGNATURE_HEADER,
  WEBHOOK_EVENTS,
  WebhookSender,
  sign,
  urlError,
  type PostFn,
  type WebhookPayload,
} from './webhook.js';
import { WebhookService } from './webhook-service.js';

const SECRET = 'un-secret-de-test-assez-long';
const target = { url: 'https://supervision.exemple.invalid/hook', secret: SECRET };

/** Faux envoi : garde chaque requête ; `answer` donne le statut (ou lève). */
function recorder(
  answer: (n: number) => Promise<{ status: number }> = () => Promise.resolve({ status: 204 }),
) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const post: PostFn = (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return answer(calls.length);
  };
  return { post, calls };
}

function senderWith(post: PostFn) {
  const warnings: Record<string, unknown>[] = [];
  const waits: number[] = [];
  const sender = new WebhookSender({
    post,
    logger: { warn: (obj) => warnings.push(obj) },
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  return { sender, warnings, waits };
}

// Les plans sont datés de leur création réelle : les horloges des tests sont en 2030.
const plan = {
  name: 'Mails de la direction',
  scope: 'selection' as const,
  dataTypes: ['mail' as const, 'onedrive' as const],
  selection: ['claire.durand@exemple.invalid'],
  rpoHours: 4 as const,
  rtoHours: null,
  retentionDays: 30,
  gdprJustification: 'Obligation de conservation.',
};

function setupService(post: PostFn, now = new Date('2030-11-30T10:00:00Z')) {
  const plans = SqlitePlanStore.open(':memory:');
  const store = SqliteWebhookStore.open(':memory:');
  const { sender, warnings } = senderWith(post);
  const clock = { now };
  const service = new WebhookService({
    store,
    plans,
    sender,
    tenant: '00000000-0000-0000-0000-000000000000',
    logger: { error: () => undefined },
    now: () => clock.now,
  });
  return { plans, store, sender, service, clock, warnings };
}

describe('webhook : signature et adresse', () => {
  it('signs the exact JSON body with HMAC-SHA256, verifiable with the secret', async () => {
    const { post, calls } = recorder();
    const { sender } = senderWith(post);
    const payload: WebhookPayload = {
      version: 1,
      event: 'backup.failed',
      at: '2030-11-30T10:00:00.000Z',
      tenant: 't',
      plan: { id: 'p1', name: 'Plan' },
      workloads: ['mail'],
      text: 'Sauvegarde en échec.',
    };
    expect(await sender.attempt(target, payload)).toEqual({ ok: true, status: 204 });
    const [call] = calls;
    expect(JSON.parse(call!.body)).toEqual(payload);
    // Vérification côté récepteur, comme dans docs/supervision.md.
    const expected = Buffer.from(
      'sha256=' + createHmac('sha256', SECRET).update(call!.body).digest('hex'),
    );
    const received = Buffer.from(call!.headers[SIGNATURE_HEADER]!);
    expect(received.length === expected.length && timingSafeEqual(received, expected)).toBe(true);
    expect(sign('autre-secret-quelconque', call!.body)).not.toBe(call!.headers[SIGNATURE_HEADER]);
    expect(call!.headers['x-backup365-event']).toBe('backup.failed');
  });

  it('accepts https only', () => {
    expect(urlError('https://supervision.exemple.invalid/hook')).toBeNull();
    expect(urlError('http://supervision.exemple.invalid/hook')).toBe('https_required');
    expect(urlError('ftp://supervision.exemple.invalid/')).toBe('https_required');
    expect(urlError('https://user:pw@supervision.exemple.invalid/')).toBe('invalid_url');
    expect(urlError('pas une adresse')).toBe('invalid_url');
  });
});

describe('webhook : nouveaux essais', () => {
  it('retries after a failure and stops at the first success', async () => {
    const { post, calls } = recorder((n) =>
      n === 1 ? Promise.reject(new Error('ECONNREFUSED')) : Promise.resolve({ status: 200 }),
    );
    const { sender, warnings, waits } = senderWith(post);
    const payload = {
      version: 1,
      event: 'backup.late',
      at: '',
      tenant: null,
      plan: null,
      workloads: [],
      text: '',
    } as const;
    sender.deliver(target, { ...payload, workloads: [] });
    await sender.idle();
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([60_000]);
    expect(warnings).toEqual([]);
  });

  it('gives up after 3 spaced retries with one log line, without the address', async () => {
    const { post, calls } = recorder(() => Promise.resolve({ status: 500 }));
    const { sender, warnings, waits } = senderWith(post);
    sender.deliver(target, {
      version: 1,
      event: 'backup.failed',
      at: '',
      tenant: null,
      plan: null,
      workloads: [],
      text: '',
    });
    await sender.idle();
    expect(calls).toHaveLength(4);
    expect(waits).toEqual([60_000, 300_000, 900_000]);
    expect(warnings).toEqual([{ event: 'backup.failed', attempts: 4, code: 'http_500' }]);
    expect(JSON.stringify(warnings)).not.toContain('supervision.exemple.invalid');
  });
});

describe('webhook : événements', () => {
  it('sends backup.failed and backup.late only, without mail content nor file name', async () => {
    const { post, calls } = recorder();
    const { plans, store, sender, service, clock } = setupService(post);
    const created = plans.create(plan);
    store.save(target.url, SECRET, clock.now.toISOString());
    await service.tick(); // premier relevé : rien d'antérieur n'est envoyé
    await sender.idle();
    expect(calls).toHaveLength(0);

    // Une réussite ne déclenche rien ; un échec (élément = boîte, nom de fichier en code) si.
    clock.now = new Date('2030-11-30T10:05:00Z');
    const ok = plans.startRun(created.id, 'claire.durand@exemple.invalid', '2030-11-30T10:01:00Z')!;
    plans.finishRun(ok, 'success', '2030-11-30T10:02:00Z');
    const ko = plans.startRun(created.id, 'paul.martin@exemple.invalid', '2030-11-30T10:03:00Z')!;
    plans.finishRun(ko, 'failed', '2030-11-30T10:04:00Z', 'Rapport-confidentiel.docx');
    await service.tick();
    await sender.idle();
    expect(calls).toHaveLength(1);

    // Plus de 4 h sans réussite : le plan passe en retard, une seule fois.
    clock.now = new Date('2030-11-30T16:00:00Z');
    const late = plans.startRun(created.id, 'paul.martin@exemple.invalid', '2030-11-30T15:00:00Z')!;
    plans.finishRun(late, 'success', '2030-11-30T15:10:00Z', undefined, {
      noSnapshotReason: undefined,
    });
    clock.now = new Date('2030-11-30T20:00:00Z');
    await service.tick();
    await service.tick();
    await sender.idle();

    const bodies = calls.map((c) => JSON.parse(c.body) as WebhookPayload);
    expect(bodies.map((b) => b.event)).toEqual(['backup.failed', 'backup.late']);
    for (const body of bodies) {
      expect(WEBHOOK_EVENTS).toContain(body.event);
      expect(Object.keys(body).sort()).toEqual(
        ['at', 'event', 'plan', 'tenant', 'text', 'version', 'workloads'].sort(),
      );
      expect(body).toMatchObject({
        tenant: '00000000-0000-0000-0000-000000000000',
        plan: { id: created.id, name: 'Mails de la direction' },
        workloads: ['mail', 'onedrive'],
      });
    }
    expect(bodies[0]!.at).toBe('2030-11-30T10:04:00Z');
    expect(bodies[0]!.text).toContain('1 élément en échec');
    const raw = calls.map((c) => c.body).join('\n');
    expect(raw).not.toContain('exemple.invalid'); // ni boîte, ni compte
    expect(raw).not.toContain('.docx'); // ni nom de fichier
    expect(raw).not.toContain(SECRET);
  });

  it('sends nothing when disabled', async () => {
    const { post, calls } = recorder();
    const { plans, store, service, sender, clock } = setupService(post);
    const created = plans.create(plan);
    store.save(null, undefined, clock.now.toISOString());
    const ko = plans.startRun(created.id, 'a', '2030-11-30T11:00:00Z')!;
    plans.finishRun(ko, 'failed', '2030-11-30T11:01:00Z', 'error');
    clock.now = new Date('2030-11-30T12:00:00Z');
    await service.tick();
    await sender.idle();
    expect(calls).toHaveLength(0);
  });

  it('reports an interrupted run as failed, and a plan younger than its RPO is not late', async () => {
    const { post, calls } = recorder();
    // Horloge réelle : le plan vient d'être créé, sans aucune exécution.
    const { plans, store, service, sender } = setupService(post, new Date());
    plans.create({ ...plan, name: 'Tout neuf' });
    const created = plans.create(plan);
    store.save(target.url, SECRET, new Date(Date.now() - 60_000).toISOString());
    store.markLate([]); // relevé déjà fait : un plan en retard serait signalé
    const run = plans.startRun(created.id, 'a', new Date(Date.now() - 30_000).toISOString())!;
    plans.finishRun(run, 'failed', new Date(Date.now() - 10_000).toISOString(), 'interrupted');
    await service.tick();
    await sender.idle();
    expect(calls.map((c) => (JSON.parse(c.body) as WebhookPayload).event)).toEqual([
      'backup.failed',
    ]);
  });

  it('never blocks nor slows a backup when the webhook does not answer', async () => {
    // Le webhook ne répond jamais.
    const { post, calls } = recorder(() => new Promise<never>(() => undefined));
    const { plans, store, service, clock } = setupService(post);
    const created = plans.create({ ...plan, selection: ['a', 'b'] });
    store.save(target.url, SECRET, clock.now.toISOString());
    await service.tick();
    let fail = true;
    const scheduler = new PlanScheduler({
      plans,
      executeur: { execute: () => (fail ? Promise.reject(new Error('x')) : Promise.resolve()) },
      listItems: (p) => Promise.resolve(p.selection),
      logger: { info: () => undefined, error: () => undefined },
      now: () => clock.now,
    });
    clock.now = new Date('2030-11-30T10:30:00Z');
    const first = await scheduler.runNow(created);
    await first.done;
    // Le passage du webhook rend la main alors que l'envoi reste sans réponse.
    await service.tick();
    expect(calls).toHaveLength(1);
    // La sauvegarde suivante part et se termine pendant que le webhook attend toujours.
    fail = false;
    const second = await scheduler.runNow(created);
    await second.done;
    expect(plans.listRuns(created.id, 10).map((r) => r.status)).toEqual([
      'success',
      'success',
      'failed',
      'failed',
    ]);
  });
});
