import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  RETENTION_TEXT,
  RetentionView,
  excessLabel,
  fetchRetention,
  tablePlans,
  type RetentionExcessItem,
  type RetentionState,
} from './plans/RetentionSimulation.js';
import { recapRows, emptyForm, retentionHelp } from './plans/form.js';
import type { PlanItem } from './plans/model.js';
import { StepWhat } from './plans/wizard/StepWhat.js';

const plan = (id: string, name: string, retentionDays: number, over: Partial<PlanItem> = {}) =>
  ({
    id,
    name,
    retentionDays,
    compliance: {
      state: 'compliant',
      lastSuccessAt: '2026-11-30T07:00:00.000Z',
      lastRestorePointAt: '2026-11-30T07:00:00.000Z',
    },
    lastRun: null,
    ...over,
  }) as PlanItem;

const excess = (over: Partial<RetentionExcessItem>): RetentionExcessItem => ({
  planId: 'p1',
  retentionDays: 90,
  cutoff: '2026-08-28T12:00:00.000Z',
  snapshots: 0,
  items: 0,
  bytes: 0,
  oldestAt: null,
  ...over,
});

const text = (html: string) => html.replace(/<[^>]+>/g, ' ');

describe('section Conservation (issues #79, #698)', () => {
  it('dit ce qui dépasse la durée de chaque plan, avec le volume, et que rien n’est supprimé', () => {
    const html = renderToStaticMarkup(
      <RetentionView
        state={[
          excess({ snapshots: 2, items: 1, bytes: 1_850_000_000 }),
          excess({ planId: 'p2', retentionDays: 365 }),
        ]}
        plans={[plan('p1', 'Mails', 90), plan('p2', 'Direction', 365)]}
      />,
    );
    const out = text(html);
    expect(html).toContain('<h2 id="retention-title">Conservation</h2>');
    expect(out).toContain(
      'Aucune sauvegarde n’est supprimée. Voici ce qui dépasse aujourd’hui la durée fixée par chaque plan.',
    );
    expect(out).toContain('Mails');
    expect(out).toContain(
      'Durée 90 jours : 2 points de restauration (1 élément) antérieurs au 28/08/2026, 1,9 Go.',
    );
    expect(out).toContain('Direction');
    expect(out).toContain('Durée 1 an : rien ne la dépasse.');
    // Pas de second tableau sur l'écran des plans.
    expect(html).not.toContain('<table');
  });

  it('accorde au singulier et ignore un plan inconnu de la liste', () => {
    expect(excessLabel(excess({ snapshots: 1, items: 1, bytes: 842 }))).toBe(
      'Durée 90 jours : 1 point de restauration (1 élément) antérieur au 28/08/2026, 842 o.',
    );
    const html = renderToStaticMarkup(
      <RetentionView state={[excess({ planId: 'gone' })]} plans={[plan('p1', 'Mails', 90)]} />,
    );
    expect(html).not.toContain('<dl');
  });

  it('ne parle ni de simulation ni de travail en cours, ni ici ni à la création', () => {
    const states: RetentionState[] = [
      [excess({ snapshots: 1, items: 1, bytes: 1 })],
      'loading',
      'error',
    ];
    const texts = [
      ...states.map((s) =>
        text(renderToStaticMarkup(<RetentionView state={s} plans={[plan('p1', 'Mails', 90)]} />)),
      ),
      ...recapRows(emptyForm()).map(([k, v]) => `${k} ${v}`),
      retentionHelp(365),
      // Étape 1 de la création, sélecteurs vides (boîtes et sites).
      text(
        renderToStaticMarkup(
          <StepWhat
            form={{ ...emptyForm(), scope: 'selection', dataTypes: ['mail', 'sharepoint'] }}
            errors={{}}
            mailboxes={[]}
            sites={[]}
            patch={() => undefined}
          />,
        ),
      ),
    ];
    expect(texts.at(-1)).toContain('Aucune boîte à choisir.');
    expect(texts.at(-1)).toContain('Aucun site à choisir.');
    for (const t of texts) expect(t).not.toMatch(/simulation|pour l’instant/i);
    expect(recapRows(emptyForm())).toContainEqual([
      'Durée de conservation',
      '1 an, rien n’est supprimé',
    ]);
  });

  it('ne nomme que les plans du tableau : en échec seulement dans cette vue', () => {
    const plans = [
      plan('p1', 'Boîtes mail, quotidien', 90),
      plan('p2', 'Boîte direction, quotidien', 365, {
        compliance: { state: 'failed', lastSuccessAt: null, lastRestorePointAt: null },
      }),
      plan('p3', 'OneDrive, quotidien', 365),
      plan('p4', 'SharePoint, quotidien', 365),
    ];
    expect(tablePlans(plans, false)).toEqual(plans);
    const shown = tablePlans(plans, true);
    expect(shown.map((p) => p.name)).toEqual(['Boîte direction, quotidien']);
    const out = text(
      renderToStaticMarkup(
        <RetentionView
          state={plans.map((p) => excess({ planId: p.id, snapshots: 1, items: 1, bytes: 9 }))}
          plans={shown}
        />,
      ),
    );
    expect(out).toContain('Boîte direction, quotidien');
    for (const name of ['Boîtes mail', 'OneDrive', 'SharePoint']) expect(out).not.toContain(name);
    // Aucun plan en échec : la vue montre tout le tableau, la section aussi.
    expect(tablePlans([plans[0]!], true)).toHaveLength(1);
  });

  it('un plan sans point de restauration n’a aucune sauvegarde à conserver', () => {
    const nothing = {
      compliance: { state: 'late', lastSuccessAt: null, lastRestorePointAt: null },
    } as Partial<PlanItem>;
    const html = renderToStaticMarkup(
      <RetentionView
        state={[excess({ snapshots: 1, items: 1, bytes: 1_850_000_000 })]}
        plans={[
          plan('p1', 'Boîtes mail, quotidien', 90, nothing),
          plan('p2', 'Direction', 365, nothing),
        ]}
      />,
    );
    const out = text(html);
    expect(out.match(/Aucune sauvegarde à conserver\./g)).toHaveLength(2);
    expect(out).not.toMatch(/point de restauration|Go/);
  });

  it('montre le chargement et l’indisponibilité du stockage', () => {
    expect(renderToStaticMarkup(<RetentionView state="loading" plans={[]} />)).toContain(
      RETENTION_TEXT.loading,
    );
    expect(renderToStaticMarkup(<RetentionView state="error" plans={[]} />)).toContain(
      RETENTION_TEXT.error,
    );
  });

  it('lit la route de simulation et lève hors 2xx', async () => {
    const urls: string[] = [];
    const ok = (url: RequestInfo | URL) => {
      urls.push(String(url));
      return Promise.resolve(Response.json({ items: [excess({ snapshots: 3 })] }));
    };
    expect((await fetchRetention(ok as typeof fetch))[0]?.snapshots).toBe(3);
    expect(urls).toEqual(['/api/plans/retention']);
    const ko = () => Promise.resolve(new Response('', { status: 503 }));
    await expect(fetchRetention(ko as typeof fetch)).rejects.toThrow();
  });
});
