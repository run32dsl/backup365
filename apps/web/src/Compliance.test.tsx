import { resolveObjectURL } from 'node:buffer';
import { createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { navEntries, screenFor } from './app/routing.js';
import { targetView } from './auditLabels.js';
import {
  COMPLIANCE_LABELS as L,
  PERIOD_ERRORS,
  fetchComplianceSummary,
  generateDossier,
  generatedSentence,
  last12Months,
  periodOf,
  previousYear,
  reasonError,
  summaryLines,
  type ComplianceSummary,
  type DossierResult,
} from './compliance.js';
import { CheckStep } from './compliance/CheckStep.js';
import { PeriodStep } from './compliance/PeriodStep.js';
import { ResultView } from './compliance/ResultView.js';
import { CompliancePage } from './CompliancePage.js';
import { SettingsNav } from './ui/index.js';

const NOW = new Date('2026-11-30T09:14:00Z');
const noop = () => undefined;
const PERIOD = { from: '2025-12-01', to: '2026-11-30' };

const SUMMARY: ComplianceSummary = {
  period: PERIOD,
  plans: 3,
  missingJustification: [],
  accesses: { consultation: 30, export: 8, restauration: 4 },
  reasons: { notAsked: 0, missing: 0 },
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/\s+/g, ' ');

const check = (over: Partial<Parameters<typeof CheckStep>[0]> = {}) =>
  renderToString(
    <CheckStep
      period={PERIOD}
      reason="Ticket INC-12345 : contrôle annuel DPO"
      summary={SUMMARY}
      generating={false}
      problem={null}
      titleRef={createRef()}
      onRetry={noop}
      onBack={noop}
      onGenerate={noop}
      {...over}
    />,
  );

describe('Conformité : accès', () => {
  it('est une vue de Réglages réservée aux administrateurs', () => {
    expect(screenFor('#/conformite', true)).toBe('compliance');
    expect(screenFor('#/conformite', false)).toBe('forbidden');
    const settings = navEntries('compliance', true).find((e) => e.label === 'Réglages');
    expect(settings?.current).toBe(true);
    expect(navEntries('compliance', true)).toHaveLength(5);
    const nav = renderToString(<SettingsNav current="compliance" />);
    expect(nav).toContain('href="#/conformite" aria-current="page">Conformité</a>');
  });
});

describe('Conformité : période et motif', () => {
  it('propose les 12 derniers mois et l’année précédente', () => {
    expect(last12Months(NOW)).toEqual(PERIOD);
    expect(previousYear(NOW)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    const html = renderToString(
      <PeriodStep
        draft={{ choice: 'last12', custom: PERIOD }}
        now={NOW}
        titleRef={createRef()}
        onChange={noop}
        onContinue={noop}
      />,
    );
    expect(text(html)).toContain('12 derniers mois');
    expect(text(html)).toContain('du 01/12/2025 au 30/11/2026');
    expect(text(html)).toContain('Année 2025');
    expect(text(html)).toContain('Autres dates');
    expect(html).not.toContain('type="date"');
  });

  it('valide les autres dates', () => {
    expect(periodOf('custom', { from: '2026-03-01', to: '2026-02-01' }, NOW)).toEqual({
      errors: { to: PERIOD_ERRORS.order },
    });
    expect(periodOf('custom', { from: '', to: '2026-02-01' }, NOW)).toEqual({
      errors: { from: PERIOD_ERRORS.missing },
    });
    expect(periodOf('custom', { from: '2026-01-01', to: '2026-01-01' }, NOW)).toEqual({
      period: { from: '2026-01-01', to: '2026-01-01' },
    });
  });

  it('exige un motif', () => {
    expect(reasonError('  ')).toBe('Saisissez le motif de l’export.');
    expect(reasonError('Ticket INC-1')).toBeUndefined();
  });
});

describe('Conformité : vérifier', () => {
  it('récapitule en clair, sans contenu de mail ni de fichier', () => {
    expect(summaryLines(SUMMARY)).toEqual([
      '3 plans de protection : contenu, durée, justification, stockage, chiffrement',
      '42 consultations, exports et restaurations, avec leur auteur et leur motif',
      'le contrôle d’intégrité du journal d’audit',
    ]);
    const t = text(check());
    expect(t).toContain('du 01/12/2025 au 30/11/2026');
    expect(t).toContain(L.noContent);
    expect(t).toContain('Motif : Ticket INC-12345');
    expect(t).toContain(L.generate);
  });

  it('ne promet « leur motif » que si chaque entrée en a un (#720)', () => {
    const line = (notAsked: number, missing: number) =>
      summaryLines({ ...SUMMARY, reasons: { notAsked, missing } })[1];
    expect(line(10, 0)).toBe(
      '42 consultations, exports et restaurations, avec leur auteur ; motif non demandé pour 10',
    );
    expect(line(10, 1)).toBe(
      '42 consultations, exports et restaurations, avec leur auteur ; motif non demandé pour 10, motif absent pour 1',
    );
    expect(line(0, 2)).toBe(
      '42 consultations, exports et restaurations, avec leur auteur ; motif absent pour 2',
    );
    expect(line(0, 0)).toContain('avec leur auteur et leur motif');
  });

  it('signale les plans à compléter, l’absence de plan et une période vide', () => {
    const t = text(
      check({
        summary: {
          ...SUMMARY,
          plans: 0,
          missingJustification: [{ id: 'p1', name: 'Direction' }],
          accesses: { consultation: 0, export: 0, restauration: 0 },
        },
      }),
    );
    expect(t).toContain('1 plan sans justification de conservation');
    expect(t).toContain(L.seePlan);
    expect(t).toContain(L.noPlan);
    expect(t).toContain(L.noAccess);
  });

  it('affiche le chargement, l’erreur de lecture, l’échec et le résultat inconnu', () => {
    expect(check({ summary: 'loading' })).toContain('role="status"');
    expect(text(check({ summary: 'error' }))).toContain(L.summaryError);
    expect(text(check({ summary: 'error' }))).not.toContain(L.generate);
    expect(text(check({ problem: { kind: 'failed', message: 'x' } }))).toContain(
      'Dossier non généré. Rien n’a été téléchargé.',
    );
    expect(text(check({ problem: { kind: 'unknown' } }))).toContain(L.unknown);
    const busy = check({ generating: true });
    expect(busy).toContain('aria-busy="true"');
    expect(text(busy)).toContain(L.generating);
  });

  it('ouvre la vue à l’étape 1, avec le titre Réglages et la vue Conformité', () => {
    const t = text(renderToString(<CompliancePage now={NOW} />));
    expect(t).toContain('Réglages');
    expect(t).toContain('Dossier de conformité');
    expect(t).toContain('Étape 1 sur 3');
  });
});

describe('Conformité : réseau', () => {
  it('lit le récapitulatif de la période', async () => {
    let url = '';
    const fetchFn = ((u: string) => {
      url = u;
      return Promise.resolve(new Response(JSON.stringify(SUMMARY)));
    }) as typeof fetch;
    expect(await fetchComplianceSummary(PERIOD, fetchFn)).toEqual(SUMMARY);
    expect(url).toBe('/api/compliance/summary?from=2025-12-01&to=2026-11-30');
  });

  it('distingue un refus, une réponse perdue et une erreur serveur', async () => {
    const refused = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'reason_required' }), { status: 400 }),
      )) as typeof fetch;
    expect(await generateDossier(PERIOD, 'x', refused)).toMatchObject({
      ok: false,
      unknown: false,
    });
    const lost = (() => Promise.reject(new TypeError('réseau'))) as typeof fetch;
    expect(await generateDossier(PERIOD, 'x', lost)).toEqual({ ok: false, unknown: true });
    const crashed = (() => Promise.resolve(new Response('{}', { status: 500 }))) as typeof fetch;
    expect(await generateDossier(PERIOD, 'x', crashed)).toEqual({ ok: false, unknown: true });
  });

  it('nomme la trace dans le journal d’audit, avec la période', () => {
    expect(
      targetView({ resource: 'compliance', target: 'from=2025-12-01;to=2026-11-30' }, null),
    ).toEqual({ name: 'Dossier de conformité', secondary: 'du 01/12/2025 au 30/11/2026' });
  });

  it('date le résultat en UTC', () => {
    expect(generatedSentence('2026-11-30T09:14:05.000Z')).toBe(
      'Dossier généré le 30/11/2026 à 09:14 UTC',
    );
  });
});

describe('Conformité : résultat', () => {
  const RESULT: DossierResult = {
    generatedAt: '2026-12-01T11:55:00.000Z',
    integrity: {
      ok: true,
      entries: 12,
      sentence: 'Journal d’audit intact : entrées n° 1 à 12 contrôlées.',
    },
    files: [
      { kind: 'html', name: 'dossier.html', type: 'text/html', content: '<p>dossier n° 12</p>' },
      { kind: 'plans', name: 'plans.csv', type: 'text/csv', content: 'Plan\r\n' },
      { kind: 'accesses', name: 'acces.csv', type: 'text/csv', content: 'N°\r\n' },
    ],
  };

  it('télécharge le contenu figé à la génération, sans nouvel appel au serveur', async () => {
    const calls: unknown[] = [];
    const saved = globalThis.fetch;
    globalThis.fetch = ((...args: unknown[]) => {
      calls.push(args);
      return Promise.reject(new Error('aucun appel attendu'));
    }) as typeof fetch;
    try {
      const html = renderToString(
        <ResultView result={RESULT} titleRef={createRef()} onClose={noop} />,
      );
      expect(text(html)).toContain('entrées n° 1 à 12 contrôlées');
      expect(text(html)).toContain('Consultations, exports et restaurations (CSV)');
      // Chaque lien désigne le fichier rendu à la génération : le lire deux fois donne le même.
      const hrefs = [...html.matchAll(/href="(blob:[^"]+)"/g)].map((m) => m[1]!);
      expect(hrefs).toHaveLength(3);
      for (const [i, href] of hrefs.entries()) {
        expect(await resolveObjectURL(href)?.text()).toBe(RESULT.files[i]!.content);
        expect(await resolveObjectURL(href)?.text()).toBe(RESULT.files[i]!.content);
      }
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = saved;
    }
  });
});
