import type { AuditEvent, AuditLog } from '@backup365/core';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import {
  COMPLIANCE_RESOURCE,
  NOT_ASKED,
  NOT_SET,
  accessRow,
  parsePeriod,
  planSheet,
  reasonGaps,
  storageDescription,
} from './compliance-dossier.js';
import { csvCell, escapeHtml, integritySentence, renderDossierHtml } from './compliance-render.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import { buildTestApp, testAuth } from './test-support.js';

const REASON = 'Ticket INC-12345 : contrôle annuel DPO';
const TODAY = new Date().toISOString().slice(0, 10);
const BODY = { from: '2026-01-01', to: TODAY, reason: REASON };

interface ExportResult {
  generatedAt: string;
  integrity: { ok: boolean; entries: number; brokenAt?: number; sentence: string };
  files: { kind: string; name: string; type: string; content: string }[];
}

/**
 * Journal peuplé d'accès dont les cibles et motifs techniques portent des contenus qui ne doivent
 * jamais sortir : objet de mail, chemin et nom de fichier, critères de recherche.
 */
async function seededAudit() {
  const audit = SqliteAuditLog.open(':memory:');
  const at = '2026-06-10T08:00:00.000Z';
  const events: AuditEvent[] = [
    { at, actor: 'alice', action: 'auth.login', resource: 'session' },
    {
      at,
      actor: 'alice',
      action: 'item.open',
      resource: 'mail',
      target: 'box@x.test/msg-SECRET-1',
    },
    {
      at,
      actor: 'alice',
      action: 'item.export',
      resource: 'mail',
      target: 'box@x.test/msg-SECRET-1',
      count: 1,
      reason: 'Demande RH',
    },
    {
      at,
      actor: 'dpo',
      action: 'list.view',
      resource: 'mail.search.all',
      target: 'address=paul%40x.test;subject=Facture%20Dupuis',
      count: 3,
      reason: 'Demande d’accès',
    },
    {
      at,
      actor: 'alice',
      action: 'list.view',
      resource: 'onedrive.items',
      target: 'owner@x.test/Dossier RH/salaires-2026.xlsx',
      count: 4,
    },
    {
      at,
      actor: 'alice',
      action: 'restore.request',
      resource: 'mail.restore',
      target: 'box@x.test/msg-SECRET-2',
      reason: 'from=box@x.test;to=other@x.test;reason=Départ d’un agent',
    },
    {
      at,
      actor: 'alice',
      action: 'restore.request',
      resource: 'sharepoint.restore',
      target: 'site-1/Confidentiel/contrat-signe.docx',
      reason: 'scope=item;reason=Fichier effacé',
    },
    {
      at,
      actor: 'alice',
      action: 'restore.request',
      resource: 'onedrive.restore',
      target: 'owner@x.test/Dossier RH/salaires-2026.xlsx',
      reason: '=HYPERLINK("http://x")',
    },
    { at, actor: 'alice', action: 'list.view', resource: 'audit', count: 5 },
  ];
  for (const e of events) await audit.record(e);
  return audit;
}

function seededPlans() {
  const plans = SqlitePlanStore.open(':memory:');
  const base = {
    scope: 'all' as const,
    selection: [],
    rpoHours: 24 as const,
    rtoHours: null,
    dataTypes: ['mail' as const, 'onedrive' as const],
  };
  plans.create({
    ...base,
    name: 'Agents',
    retentionDays: 1825,
    gdprJustification: 'Délai fixé par la politique d’archivage',
  });
  plans.create({
    ...base,
    name: 'Direction <b>',
    retentionDays: 90,
    gdprJustification: 'Besoin <i>métier</i>',
  });
  return plans;
}

async function adminApp(over: { audit?: AuditLog; role?: 'admin' | 'operator' } = {}) {
  const audit = over.audit ?? (await seededAudit());
  const app = buildTestApp({
    version: '1',
    audit,
    plans: seededPlans(),
    username: 'camille',
    complianceStorage: { location: 'Stockage S3 s3.x.test (région eu)', encrypted: true },
    ...(over.role ? { role: over.role } : {}),
  });
  return { app, audit };
}

async function generate(app: Awaited<ReturnType<typeof adminApp>>['app'], body: object = BODY) {
  return app.inject({ method: 'POST', url: '/api/compliance/export', payload: body });
}

describe('dossier de conformité : droits et trace', () => {
  it('refuse un opérateur (403) et consigne le refus, sur les deux routes', async () => {
    const { app, audit } = await adminApp({ role: 'operator' });
    const before = (await audit.list({ limit: 1, offset: 0 })).total;
    const res = await generate(app);
    expect(res.statusCode).toBe(403);
    const summary = await app.inject(`/api/compliance/summary?from=2026-01-01&to=${TODAY}`);
    expect(summary.statusCode).toBe(403);
    const page = await audit.list({ action: 'access.denied', limit: 10, offset: 0 });
    expect(page.items.map((e) => e.resource)).toEqual([COMPLIANCE_RESOURCE, COMPLIANCE_RESOURCE]);
    expect((await audit.list({ limit: 1, offset: 0 })).total).toBe(before + 2);
  });

  it('refuse sans session (401)', async () => {
    const app = buildApp({ version: '1', audit: await seededAudit(), auth: testAuth().auth });
    const res = await app.inject({ method: 'POST', url: '/api/compliance/export', payload: BODY });
    expect(res.statusCode).toBe(401);
  });

  it('exige un motif et une période valide, sans rien consigner', async () => {
    const { app, audit } = await adminApp();
    const before = (await audit.list({ limit: 1, offset: 0 })).total;
    expect((await generate(app, { ...BODY, reason: ' ' })).json()).toEqual({
      error: 'reason_required',
    });
    expect((await generate(app, { ...BODY, from: '2026-12-01', to: '2026-01-01' })).json()).toEqual(
      { error: 'invalid_period' },
    );
    expect((await generate(app, { ...BODY, from: '2026-02-31' })).statusCode).toBe(400);
    expect((await audit.list({ limit: 1, offset: 0 })).total).toBe(before);
  });

  it('inscrit une seule trace « item.export compliance » avec période et motif', async () => {
    const { app, audit } = await adminApp();
    const res = await generate(app);
    expect(res.statusCode).toBe(200);
    const page = await audit.list({ action: 'item.export', limit: 10, offset: 0 });
    const traces = page.items.filter((e) => e.resource === COMPLIANCE_RESOURCE);
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      actor: 'camille',
      target: `from=2026-01-01;to=${TODAY}`,
      reason: REASON,
    });
  });

  it('ne produit rien si la trace échoue', async () => {
    const real = await seededAudit();
    const audit: AuditLog = {
      record: () => Promise.reject(new Error('disque plein')),
      list: (f) => real.list(f),
      verify: () => real.verify(),
    };
    const { app } = await adminApp({ audit });
    const res = await generate(app);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('files');
  });

  it('répond 503 sans journal d’audit', async () => {
    const app = buildTestApp({ version: '1', plans: seededPlans() });
    expect((await generate(app)).statusCode).toBe(503);
  });
});

describe('dossier de conformité : contenu', () => {
  it('ne contient aucun contenu de mail ni de fichier, ni critère de recherche', async () => {
    const { app } = await adminApp();
    const body = (await generate(app)).json<ExportResult>();
    const all = body.files.map((f) => f.content).join('\n');
    for (const secret of [
      'msg-SECRET',
      'Facture',
      'Dupuis',
      'paul',
      'Dossier RH',
      'salaires',
      'Confidentiel',
      'contrat-signe',
      'from=',
      'scope=item',
    ]) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it('produit les trois fichiers attendus', async () => {
    const { app } = await adminApp();
    const body = (await generate(app)).json<ExportResult>();
    const stamp = body.generatedAt.slice(0, 10);
    expect(body.files.map((f) => f.name)).toEqual([
      `dossier-conformite-${stamp}.html`,
      `conformite-plans-${stamp}.csv`,
      `conformite-acces-${stamp}.csv`,
    ]);
    expect(body.integrity).toMatchObject({ ok: true, entries: 10 });
  });

  it('décrit les plans et les accès dans le dossier HTML, valeurs échappées, sans script', async () => {
    const { app } = await adminApp();
    const body = (await generate(app)).json<ExportResult>();
    const html = body.files[0]!.content;
    expect(html).toContain('<html lang="fr">');
    expect(html).not.toMatch(/<script|src=|href=/i);
    expect(html).toContain('Direction &lt;b&gt;');
    expect(html).toContain('Messagerie, OneDrive · toutes les sources');
    expect(html).toContain('5 ans');
    expect(html).toContain('Délai fixé par la politique d’archivage');
    expect(html).toContain('Besoin &lt;i&gt;métier&lt;/i&gt;');
    expect(html).toContain('Stockage S3 s3.x.test (région eu)');
    expect(html).toContain('Activé');
    expect(html).toContain('1 mail · boîte box@x.test · vers la boîte other@x.test');
    expect(html).toContain('Départ d’un agent');
    expect(html).toContain('1 fichier · site site-1');
    expect(html).toContain('Recherche dans toutes les boîtes (3 résultats)');
    expect(html).toContain('Par : camille · Motif : Ticket INC-12345');
    expect(html).toContain('Chaque entrée est liée à la précédente');
    expect(html).toContain('Totaux : 3 consultations, 1 export, 3 restaurations');
    expect(html).toContain('Diffusion limitée aux personnes habilitées.');
    // Ni connexion ni consultation du journal.
    expect(html).not.toContain('session');
  });

  it('affiche la légende des accès en bloc sous 900 px, pas en colonne de caractères', async () => {
    const { app } = await adminApp();
    const html = (await generate(app)).json<ExportResult>().files[0]!.content;
    const mobile = /@media screen and \(max-width:900px\)\{([\s\S]*?)\n\}/.exec(html)?.[1] ?? '';
    expect(mobile).not.toBe('');
    expect(mobile).toMatch(/(^|[,\s])caption[,{][^}]*display:block[^}]*width:100%/);
  });

  it('donne numéro et empreinte de chaque accès, en CSV neutralisé', async () => {
    const { app, audit } = await adminApp();
    const body = (await generate(app)).json<ExportResult>();
    const csv = body.files[2]!.content;
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      `${String.fromCharCode(0xfeff)}N°;Date (UTC);Qui;Action;Quoi;Motif;Empreinte`,
    );
    const open = (await audit.list({ action: 'item.open', limit: 1, offset: 0 })).items[0]!;
    expect(csv).toContain(`${open.seq};10/06/2026 08:00;alice;Consultation;`);
    expect(csv).toContain(open.hash);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(body.files[1]!.content).toContain('Agents;Messagerie, OneDrive · toutes les sources');
  });

  it('signale un journal altéré, et produit quand même les fichiers', async () => {
    const real = await seededAudit();
    const audit: AuditLog = {
      record: (e) => real.record(e),
      list: (f) => real.list(f),
      verify: () =>
        Promise.resolve({ ok: false, entries: 3, brokenAt: 4, reason: 'chaînage rompu' }),
    };
    const { app } = await adminApp({ audit });
    const body = (await generate(app)).json<ExportResult>();
    expect(body.integrity).toMatchObject({ ok: false, brokenAt: 4 });
    expect(body.files[0]!.content).toContain('Première anomalie : entrée n° 4');
  });

  it('récapitule les plans sans justification et les accès de la période', async () => {
    const { app } = await adminApp();
    const res = await app.inject(`/api/compliance/summary?from=2026-01-01&to=${TODAY}`);
    const body = res.json<{
      plans: number;
      missingJustification: { name: string }[];
      accesses: object;
    }>();
    expect(body.plans).toBe(2);
    expect(body.missingJustification).toEqual([]);
    expect(body.accesses).toEqual({ consultation: 3, export: 1, restauration: 3 });
    // Décompte des motifs de « Vérifier » (#720) : celui des lignes du dossier.
    const html = (await generate(app)).json<ExportResult>().files[0]!.content;
    const cells = (cell: string) => html.split(cell).length - 1;
    const reasons = res.json<{ reasons: { notAsked: number; missing: number } }>().reasons;
    expect(reasons.notAsked).toBeGreaterThan(0);
    expect(reasons).toEqual({
      notAsked: cells(`<td data-label="Motif" class="muted">${NOT_ASKED}</td>`),
      missing: cells(`<td data-label="Motif">${NOT_SET}</td>`),
    });
    const empty = await app.inject('/api/compliance/summary?from=2020-01-01&to=2020-12-31');
    expect(empty.json()).toMatchObject({
      accesses: { consultation: 0, export: 0, restauration: 0 },
    });
  });

  it('liste exactement les accès du récapitulatif, sans sa propre trace', async () => {
    const { app, audit } = await adminApp();
    const summary = await app.inject(`/api/compliance/summary?from=2026-01-01&to=${TODAY}`);
    const totals = summary.json<{ accesses: Record<string, number> }>().accesses;
    const announced = Object.values(totals).reduce((a, b) => a + b, 0);
    const body = (await generate(app)).json<ExportResult>();
    const html = body.files[0]!.content;
    const seqs = dossierSeqs(html);
    expect(seqs).toHaveLength(announced);
    // « Vérifier », la Synthèse et la ligne « Totaux » donnent le même nombre, au même libellé.
    expect(html).toContain(`${announced} consultations, exports et restaurations`);
    const totalsLine = /Totaux : (\d+) consultations?, (\d+) exports?, (\d+) restaurations?/.exec(
      html,
    );
    expect(totalsLine?.slice(1).reduce((a, b) => a + Number(b), 0)).toBe(announced);
    expect(html).not.toContain('Dossier de conformité</td>');
    const trace = await complianceTraces(audit);
    expect(trace).toHaveLength(1);
    expect(seqs).not.toContain(trace[0]);
    expect(html).toContain(
      `Cette génération est inscrite au journal d’audit (entrée n° ${trace[0]}).`,
    );
    // Un seul N : trace de l'en-tête, borne de la section 4 et phrase de l'écran de résultat.
    expect(body.integrity.entries).toBe(trace[0]);
    expect(html).toContain(`Entrées contrôlées : n° 1 à ${trace[0]}.`);
    expect(body.integrity.sentence).toBe(
      `Journal d’audit intact : entrées n° 1 à ${trace[0]} contrôlées.`,
    );
  });

  it('liste un dossier généré auparavant comme un export, mais pas lui-même', async () => {
    const { app, audit } = await adminApp();
    await generate(app);
    const html = (await generate(app)).json<ExportResult>().files[0]!.content;
    const [second, first] = await complianceTraces(audit);
    const seqs = dossierSeqs(html);
    expect(seqs).toContain(first);
    expect(seqs).not.toContain(second);
    expect(html).toContain(`<td data-label="N°">${first}</td>`);
    expect(html).toContain('Dossier de conformité');
    expect(html).toContain('Totaux : 3 consultations, 2 exports, 3 restaurations');
  });
});

/** Numéros des lignes de la section 3 du dossier HTML. */
function dossierSeqs(html: string): number[] {
  return [...html.matchAll(/<td data-label="N°">(\d+)<\/td>/g)].map((m) => Number(m[1]));
}

/** Numéros des traces de génération du dossier, du plus récent au plus ancien. */
async function complianceTraces(audit: AuditLog): Promise<number[]> {
  const page = await audit.list({ action: 'item.export', limit: 50, offset: 0 });
  return page.items.filter((e) => e.resource === COMPLIANCE_RESOURCE).map((e) => e.seq);
}

describe('dossier de conformité : briques', () => {
  it('désigne les entrées contrôlées par leurs numéros', () => {
    const sentence = (
      verification: Parameters<typeof integritySentence>[0]['integrity']['verification'],
    ) => integritySentence({ integrity: { verification, last: null } });
    expect(sentence({ ok: true, entries: 1 })).toBe(
      'Journal d’audit intact : entrée n° 1 contrôlée.',
    );
    expect(sentence({ ok: true, entries: 106 })).toBe(
      'Journal d’audit intact : entrées n° 1 à 106 contrôlées.',
    );
    expect(sentence({ ok: false, entries: 3, brokenAt: 4, reason: 'x' })).toBe(
      'Intégrité du journal non démontrée. Première anomalie : entrée n° 4.',
    );
  });

  it('écarte toute entrée hors de la liste autorisée', () => {
    const e = { seq: 1, previousHash: '0', hash: 'h', at: '2026-01-01T00:00:00Z', actor: 'a' };
    expect(accessRow({ ...e, action: 'auth.login', resource: 'session' })).toBeNull();
    expect(accessRow({ ...e, action: 'list.view', resource: 'audit' })).toBeNull();
    expect(accessRow({ ...e, action: 'item.open', resource: 'inconnu', target: 'x/y' })).toBeNull();
    expect(
      accessRow({ ...e, action: 'list.view', resource: 'mail.search', target: '*', count: 1 })
        ?.what,
    ).toBe('Recherche de mails (1 résultat) · toutes les boîtes');
    // Sans cible (boîte filtrée non indexée), la recherche n'est pas « toutes les boîtes » (#712),
    // et la ligne ne se lit pas comme un oubli (#720).
    expect(accessRow({ ...e, action: 'list.view', resource: 'mail.search', count: 0 })?.what).toBe(
      'Recherche de mails (0 résultat) · boîte non identifiée',
    );
    expect(
      accessRow({ ...e, action: 'list.view', resource: 'mail.search', target: '*scope' })?.what,
    ).toBe('Recherche de mails · ses boîtes autorisées');
    // Champs techniques sans motif saisi : rien n'est repris.
    expect(
      accessRow({
        ...e,
        action: 'restore.request',
        resource: 'mail.restore',
        target: 'b@x.test/m1',
        reason: 'from=b@x.test;to=c@x.test',
      })?.reason,
    ).toBe(NOT_SET);
    // Chemin de fichier dans la cible : seule la source reste.
    expect(
      accessRow({
        ...e,
        action: 'item.open',
        resource: 'onedrive.versions',
        target: 'o@x.test/Dossier RH/paie.xlsx',
      })?.what,
    ).toBe('Versions d’un fichier · OneDrive o@x.test');
  });

  it('distingue un motif non demandé d’un motif attendu mais absent (#720)', () => {
    const e = { seq: 1, previousHash: '0', hash: 'h', at: '2026-01-01T00:00:00Z', actor: 'a' };
    const open = accessRow({ ...e, action: 'item.open', resource: 'mail', target: 'b@x.test/m1' });
    expect(open).toMatchObject({ reason: NOT_ASKED, reasonAsked: false });
    const search = accessRow({ ...e, action: 'list.view', resource: 'mail.search', target: '*' });
    expect(search).toMatchObject({ reason: NOT_ASKED, reasonAsked: false });
    const exported = accessRow({
      ...e,
      action: 'item.export',
      resource: 'mail',
      target: 'b@x.test/m1',
    });
    expect(exported).toMatchObject({ reason: NOT_SET, reasonAsked: true });
    const all = accessRow({
      ...e,
      action: 'list.view',
      resource: 'mail.search.all',
      reason: 'Ticket INC-1',
    });
    expect(all).toMatchObject({ reason: 'Ticket INC-1', reasonAsked: true });
    expect(reasonGaps([open!, search!, exported!, all!])).toEqual({ notAsked: 2, missing: 1 });
    // Dans le dossier, le motif non demandé est grisé ; le motif absent ne l'est pas.
    const html = renderDossierHtml({
      period: { from: '2026-01-01', to: '2026-01-01' },
      generatedAt: '2026-01-02T00:00:00Z',
      actor: 'admin',
      reason: 'Contrôle',
      demo: false,
      plans: [],
      accesses: [open!, exported!],
      trace: null,
      integrity: { verification: { ok: true, entries: 1 }, last: null },
    });
    expect(html).toContain(`<td data-label="Motif" class="muted">${NOT_ASKED}</td>`);
    expect(html).toContain(`<td data-label="Motif">${NOT_SET}</td>`);
  });

  it('lit le journal au-delà d’une page, sans doublon, dans l’ordre', async () => {
    const audit = SqliteAuditLog.open(':memory:');
    for (let i = 0; i < 1001; i++) {
      await audit.record({
        at: '2026-06-10T08:00:00.000Z',
        actor: 'alice',
        action: 'list.view',
        resource: 'mail.search',
        target: '*',
        count: 1,
      });
    }
    const { app } = await adminApp({ audit });
    const body = (await generate(app)).json<ExportResult>();
    const rows = body.files[2]!.content.split('\r\n').slice(1, -1);
    // 1 001 consultations, sans la trace de l'export lui-même.
    expect(rows).toHaveLength(1001);
    const seqs = rows.map((r) => Number(r.split(';')[0]));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('valide la période', () => {
    expect(parsePeriod('2025-01-01', '2025-12-31')).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
    expect(parsePeriod('2025-01-01', '2025-01-01')).not.toBeNull();
    expect(parsePeriod('2025-13-01', '2025-12-31')).toBeNull();
    expect(parsePeriod('2000-01-01', '2025-12-31')).toBeNull();
  });

  it('neutralise les formules et échappe le HTML', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell('+x')).toBe("'+x");
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  });

  it('écrit « Non renseigné » pour une information absente, sans valeur supposée', () => {
    const plan = {
      id: 'p',
      createdAt: '2026-01-01T00:00:00Z',
      name: 'Direction',
      scope: 'selection',
      selection: ['a', 'b'],
      dataTypes: ['mail'],
      rpoHours: 12,
      rtoHours: null,
      retentionDays: 400,
      gdprJustification: ' ',
    } as const;
    expect(
      planSheet(
        { ...plan, selection: [...plan.selection], dataTypes: ['mail'] },
        {
          location: null,
          encrypted: null,
        },
      ),
    ).toEqual({
      name: 'Direction',
      saved: 'Messagerie · 2 sources',
      frequency: 'Toutes les 12 h',
      retention: '400 jours',
      justification: NOT_SET,
      justified: false,
      storage: NOT_SET,
      encryption: NOT_SET,
    });
  });

  it('décrit le stockage sans secret', () => {
    expect(storageDescription({ endpoint: 'https://s3.exemple.fr:9000', region: 'fr' })).toEqual({
      location: 'Stockage S3 s3.exemple.fr:9000 (région fr)',
      encrypted: true,
    });
  });
});
