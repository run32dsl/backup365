import { storageBreakdown, type StorageForecast, type StorageMeasure } from '@backup365/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { navEntries, screenFor } from './app/routing.js';
import { targetView } from './auditLabels.js';
import { StorageContent, StoragePage } from './StoragePage.js';
import { HomeAlerts } from './StorageBlocked.js';
import {
  STORAGE_LABELS,
  inputOf,
  parseCapacity,
  projectionText,
  recapText,
  thresholdLine,
  type StorageView,
} from './storage.js';
import { axisMax, chartPoints, chartSummary } from './storage/StorageChart.js';
import { StorageFillAlertView, goToUsage } from './storage/StorageFillAlert.js';
import { MeasuresTable } from './storage/StorageTables.js';

const noop = () => undefined;
/** Espaces insécables rendus ordinaires, pour comparer aux textes de la maquette. */
const plain = (s: string): string => s.replace(/\u00a0/g, ' ').replace(/&#x27;/g, '’');

const forecast: StorageForecast = {
  measuredDay: '2026-11-30',
  usedBytes: 2.62e12,
  capacityBytes: 4e12,
  thresholdPct: 80,
  percent: 65.5,
  level: 'ok',
  growth30: 6e9,
  growth90: 5e9,
  availableFrom: null,
  saturation: { kind: 'date', day: '2027-07-18', days: 230 },
  threshold: { kind: 'date', day: '2027-03-07', days: 97 },
  stale: false,
};

const view = (f: StorageForecast | null): StorageView => ({
  settings: { capacityBytes: f?.capacityBytes ?? null, thresholdPct: 80 },
  forecast: f,
  measures: [
    { day: '2026-10-31', totalBytes: 2.44e12 },
    { day: '2026-11-30', totalBytes: 2.62e12 },
  ],
  services: [{ service: 'mail', bytes: 1.1e12, change30: 6e10 }],
  plans: [
    { planId: 'p1', name: 'Messagerie des services', bytes: 1.1e12, change30: 6e10 },
    { planId: null, name: null, bytes: 1.52e12, change30: 1.2e11 },
  ],
  changeSince: null,
});

const render = (f: StorageForecast | null | 'loading' | 'error') =>
  plain(
    renderToStaticMarkup(
      <StorageContent
        state={f === 'loading' || f === 'error' ? f : view(f)}
        period={30}
        onPeriod={noop}
        onRetry={noop}
      />,
    ),
  );

describe('page Stockage', () => {
  it('répond en tête : occupation, croissance, date estimée et seuil (maquette, 1280 px)', () => {
    const html = render(forecast);
    expect(html).toContain('2,62 To sur 4,00 To');
    expect(html).toContain('66 % <span aria-hidden="true">✔</span> Sous le seuil');
    expect(html).toContain('30 jours : +6 Go/jour');
    expect(html).toContain('90 jours : +5 Go/jour');
    expect(html).toContain('18/07/2027 (230 jours)');
    expect(html).toContain('Seuil de 80 % : 07/03/2027');
    expect(html).toContain(STORAGE_LABELS.note);
    expect(html).toContain('role="img"');
    expect(html).toContain('De 2,44 To à 2,62 To en 30 jours');
    expect(html).toContain('Messagerie des services');
    expect(html).toContain('Autres données');
    expect(html).toContain('+180 Go');
  });

  it('plan sans mesure : sa ligne, « non mesuré » et « — », hors du total (#700)', () => {
    const v = view(forecast);
    const html = plain(
      renderToStaticMarkup(
        <StorageContent
          state={{
            ...v,
            plans: [
              v.plans[0]!,
              { planId: 'p2', name: 'Créé après la mesure', bytes: null, change30: null },
              v.plans[1]!,
            ],
          }}
          period={30}
          onPeriod={noop}
          onRetry={noop}
        />,
      ),
    );
    expect(html).toMatch(
      /Créé après la mesure<\/th><td[^>]*><span class="cell-muted">non mesuré<\/span><\/td><td[^>]*>—<\/td>/,
    );
    // Le total reste la somme des lignes mesurées : 1,10 To + 1,52 To, +180 Go.
    expect(html).toMatch(/Total<\/strong><\/th><td[^>]*>2,62 To<\/td><td[^>]*>\+180 Go<\/td>/);
  });

  it('au seuil : avertissement ; plein : erreur à la place', () => {
    const warning = render({
      ...forecast,
      percent: 82,
      level: 'warning',
      threshold: { kind: 'reached' },
    });
    expect(warning).toContain('Stockage à 82 %');
    expect(warning).toContain('Seuil d’alerte de 80 % dépassé.');
    expect(warning).toContain('Seuil de 80 % dépassé');
    const full = render({
      ...forecast,
      percent: 101,
      level: 'full',
      saturation: { kind: 'reached' },
    });
    expect(full).toContain(STORAGE_LABELS.fullTitle);
    expect(full).not.toContain('Stockage à');
  });

  it('sans capacité : ni pourcentage, ni seuil, ni date ; la croissance reste', () => {
    const html = render({
      ...forecast,
      capacityBytes: null,
      percent: null,
      level: null,
      saturation: null,
      threshold: null,
    });
    expect(html).toContain('2,62 To occupés');
    expect(html).toContain(STORAGE_LABELS.noCapacity);
    expect(html).toContain('30 jours : +6 Go/jour');
    expect(html).not.toContain('Seuil');
    expect(html).not.toContain(' %');
  });

  it('moins de 7 mesures : la date de disponibilité remplace croissance et dates', () => {
    const html = render({
      ...forecast,
      growth30: null,
      growth90: null,
      saturation: null,
      threshold: null,
      availableFrom: '2026-12-04',
    });
    expect(html).toContain('Disponible à partir du 04/12/2026.');
    expect(html).toContain('Moyenne quotidienne et saturation estimées à partir du 04/12/2026.');
    expect(html).not.toContain('Estimation disponible');
    expect(html).toContain('+180 Go depuis le 31/10/2026');
    // Une seule mesure : aucune variation observée, la note seule.
    const single = plain(
      renderToStaticMarkup(
        <StorageContent
          state={{
            ...view({ ...forecast, growth30: null, saturation: null, availableFrom: '2026-12-06' }),
            measures: [{ day: '2026-11-30', totalBytes: 2.62e12 }],
          }}
          period={30}
          onPeriod={noop}
          onRetry={noop}
        />,
      ),
    );
    expect(single).not.toContain('depuis le 30/11/2026</p>');
    expect(single).toContain('Moyenne quotidienne et saturation estimées à partir du 06/12/2026.');
  });

  describe('cinq mesures de démo, du 27/11 au 01/12 (#726)', () => {
    const GO = 1e9;
    // Plan « Courrier » et « Autres données » ; « Messagerie Direction » créé après la mesure.
    const measure = (day: string, mail: number, other: number): StorageMeasure => ({
      day,
      totalBytes: (mail + other) * GO,
      byService: { mail: mail * GO, onedrive: 0, sharepoint: 0, other: other * GO },
      byPlan: { p1: mail * GO },
    });
    const measures = [
      measure('2026-11-27', 3, 0.4),
      measure('2026-11-28', 4, 0.4),
      measure('2026-11-29', 5.5, 0.4),
      measure('2026-11-30', 7.2, 0.4),
      measure('2026-12-01', 15.6, 0.4),
    ];
    const demo = (period: 30 | 90, measuresOpen = false) => {
      const breakdown = storageBreakdown(measures, [
        { id: 'p1', name: 'Courrier' },
        { id: 'p2', name: 'Messagerie Direction' },
      ]);
      return plain(
        renderToStaticMarkup(
          <StorageContent
            state={{
              settings: { capacityBytes: 25e9, thresholdPct: 80 },
              forecast: {
                ...forecast,
                measuredDay: '2026-12-01',
                usedBytes: 16e9,
                capacityBytes: 25e9,
                percent: 64,
                growth30: null,
                growth90: null,
                saturation: null,
                threshold: null,
                availableFrom: '2026-12-03',
              },
              measures: measures.map((m) => ({ day: m.day, totalBytes: m.totalBytes })),
              ...breakdown,
            }}
            period={period}
            onPeriod={noop}
            onRetry={noop}
            measuresOpen={measuresOpen}
          />,
        ),
      );
    };

    it('les deux tableaux titrent « Depuis le 27/11 » et donnent une variation signée par ligne', () => {
      const html = demo(30);
      const headers = html.match(/<th scope="col"[^>]*>Depuis le 27\/11<\/th>/g);
      expect(headers).toHaveLength(2);
      expect(html).not.toContain('Sur 30 jours');
      // Total des deux tableaux : +12,6 Go ; « Autres données », inchangé, « +0 Mo ».
      expect(
        html.match(/Total<\/strong><\/th><td[^>]*>16 Go<\/td><td[^>]*>\+12,6 Go<\/td>/g),
      ).toHaveLength(2);
      expect(html).toMatch(/Autres données<\/th><td[^>]*>400 Mo<\/td><td[^>]*>\+0 Mo<\/td>/);
      // « — » reste réservé à la ligne non mesurée.
      expect(html.match(/<td[^>]*>—<\/td>/g)).toHaveLength(1);
      expect(html).toMatch(
        /Messagerie Direction<\/th><td[^>]*><span class="cell-muted">non mesuré<\/span><\/td><td[^>]*>—<\/td>/,
      );
    });

    it('« Croissance moyenne » donne la variation observée ; la saturation, sa date, une fois', () => {
      const html = demo(30);
      expect(html).toContain('<p class="storage-figure">+12,6 Go depuis le 27/11/2026</p>');
      expect(html).toContain(
        '<p class="storage-note">Moyenne quotidienne et saturation estimées à partir du 03/12/2026.</p>',
      );
      expect(html.match(/Disponible à partir du 03\/12\/2026\./g)).toHaveLength(1);
      expect(html).not.toContain('Estimation disponible');
    });

    it('30 et 90 jours disent depuis quand les mesures existent', () => {
      for (const period of [30, 90] as const) {
        expect(demo(period)).toContain(
          '<p id="storage-period-help" class="field-help">Mesures disponibles depuis le 27/11/2026.</p>',
        );
      }
    });

    it('le lien des mesures bascule entre « Voir » et « Masquer », avec aria-expanded', () => {
      expect(demo(30)).toContain(
        '<summary aria-expanded="false">Voir les mesures en tableau</summary>',
      );
      const open = demo(90, true);
      expect(open).toContain('<details class="storage-measures" open="">');
      expect(open).toContain(
        '<summary aria-expanded="true">Masquer les mesures en tableau</summary>',
      );
    });

    it('à partir de 30 jours de mesures : « Sur 30 jours », sans ligne sous « Période »', () => {
      const long = storageBreakdown(
        [measure('2026-10-31', 1, 0.4), ...measures],
        [{ id: 'p1', name: 'Courrier' }],
      );
      expect(long.changeSince).toBeNull();
      const html = plain(
        renderToStaticMarkup(
          <StorageContent
            state={{
              ...view(forecast),
              ...long,
              measures: [
                { day: '2026-10-31', totalBytes: 1 },
                { day: '2026-12-01', totalBytes: 2 },
              ],
            }}
            period={30}
            onPeriod={noop}
            onRetry={noop}
          />,
        ),
      );
      expect(html.match(/<th scope="col"[^>]*>Sur 30 jours<\/th>/g)).toHaveLength(2);
      expect(html).not.toContain('Depuis le');
      expect(html).not.toContain('Mesures disponibles depuis');
    });
  });

  it('mesure ancienne, chargement, erreur et vide', () => {
    expect(render({ ...forecast, stale: true, measuredDay: '2026-11-26' })).toContain(
      'Dernière mesure le 26/11/2026. Prévenez l’exploitant du serveur.',
    );
    expect(render('loading')).toContain('Chargement du stockage…');
    expect(render('error')).toContain('Impossible d’afficher le stockage.');
    const empty = render(null);
    expect(empty).toContain(STORAGE_LABELS.empty);
    expect(empty).not.toContain('<svg');
  });

  it('« Par service » et « Par plan » restent des tableaux sous 900 px, total marqué (#690)', () => {
    const html = render(forecast);
    const tables = html.match(/<table [^>]*>/g) ?? [];
    const kept = tables.filter((t) => t.includes('class="data-table table-keep"'));
    // Les deux répartitions et « Mesures quotidiennes » (#692).
    expect(tables).toHaveLength(3);
    expect(kept).toHaveLength(3);
    expect(html.match(/<tr [^>]*class="row-total"/g)).toHaveLength(2);
    expect(html).toContain('<th scope="col" role="columnheader" class="num nowrap">Volume</th>');
  });

  it('« Mesures quotidiennes » reste un tableau sous 900 px, avec ou sans capacité (#692)', () => {
    const points = view(forecast).measures;
    for (const [capacity, headers] of [
      [4e12, ['Date', 'Place occupée', 'Part de la capacité']],
      [null, ['Date', 'Place occupée']],
    ] as const) {
      const html = plain(
        renderToStaticMarkup(<MeasuresTable points={points} capacity={capacity} />),
      );
      expect(html).toContain('<table class="data-table table-keep"');
      expect(html).toContain('Mesures quotidiennes');
      const cols = [...html.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
      expect(cols).toEqual(headers);
      // La date tient sur une ligne : « 01/12/2026 » ne se coupe pas après la barre.
      expect(html).toContain(
        '<th scope="row" role="rowheader"><span class="nowrap">30/11/2026</span>',
      );
    }
  });
});

describe('dates estimées', () => {
  it('écrit chaque cas en clair', () => {
    expect(projectionText({ kind: 'stable' })).toBe('Aucune saturation prévue au rythme actuel.');
    expect(projectionText({ kind: 'far' })).toBe('Dans plus de 2 ans');
    expect(thresholdLine({ kind: 'stable' }, 80)).toBeNull();
  });
});

describe('boîte « Capacité de stockage »', () => {
  it('lit la saisie, en Go ou en To, avec une virgule', () => {
    expect(parseCapacity({ amount: '3,2', unit: 'To', threshold: '80' })).toEqual({
      ok: true,
      settings: { capacityBytes: 3.2e12, thresholdPct: 80 },
    });
    expect(parseCapacity({ amount: '500', unit: 'Go', threshold: '90' })).toMatchObject({
      settings: { capacityBytes: 5e11 },
    });
  });

  it('refuse 0, un texte et un seuil hors de 50 à 95 %', () => {
    expect(parseCapacity({ amount: '0', unit: 'To', threshold: '80' })).toEqual({
      ok: false,
      capacity: 'Saisissez un nombre supérieur à 0.',
    });
    for (const amount of ['1e20', '0x50', '200000']) {
      expect(parseCapacity({ amount, unit: 'To', threshold: '80' }).ok).toBe(false);
    }
    expect(parseCapacity({ amount: 'abc', unit: 'To', threshold: '96' })).toEqual({
      ok: false,
      capacity: 'Saisissez un nombre supérieur à 0.',
      threshold: 'Choisissez un seuil entre 50 et 95 %.',
    });
  });

  it('reprend les réglages enregistrés et les dit en clair', () => {
    expect(inputOf({ capacityBytes: 4e12, thresholdPct: 80 })).toEqual({
      amount: '4',
      unit: 'To',
      threshold: '80',
    });
    expect(inputOf({ capacityBytes: null, thresholdPct: 80 }).amount).toBe('');
    expect(plain(recapText(4e12, 80))).toBe(
      'En clair : vous serez alerté à partir de 3,20 To occupés (80 % de 4,00 To).',
    );
  });
});

describe('accueil', () => {
  const alert = {
    level: 'warning' as const,
    percent: 82,
    saturation: { kind: 'date' as const, day: '2027-03-30', days: 120 },
  };

  it('avertit l’administrateur avec les chiffres et « Voir l’occupation du stockage »', () => {
    const html = plain(renderToStaticMarkup(<StorageFillAlertView alert={alert} admin />));
    expect(html).toContain('Stockage à 82 %');
    expect(html).toContain('Saturation estimée le 30/03/2027.');
    expect(html).toMatch(/<button[^>]*>Voir l’occupation du stockage<\/button>/u);
    expect(html).not.toContain('Voir le stockage');
  });

  it('« Voir l’occupation du stockage » ouvre la vue Stockage, onglet actif (#678)', () => {
    const location = { hash: '#/' };
    goToUsage(location);
    expect(location.hash).toBe('#/stockage');
    expect(screenFor(location.hash, true)).toBe('storage');
    const page = renderToStaticMarkup(<StoragePage />);
    expect(page.match(/aria-current="page"/gu)).toHaveLength(1);
    expect(page).toContain('<a href="#/stockage" aria-current="page">Stockage</a>');
    expect(page).toContain('<h1>Stockage</h1>');
  });

  it('avertit un opérateur sans chiffre ni lien, et dit « plein » à 100 %', () => {
    const warning = renderToStaticMarkup(
      <StorageFillAlertView alert={{ level: 'warning' }} admin={false} />,
    );
    expect(warning).toContain(STORAGE_LABELS.operatorWarning);
    expect(warning).not.toContain('%');
    expect(warning).not.toContain(STORAGE_LABELS.seeUsage);
    const full = renderToStaticMarkup(
      <StorageFillAlertView alert={{ level: 'full' }} admin={false} />,
    );
    expect(full).toContain('L’espace de sauvegarde est plein.');
    expect(full).toContain('alert-error');
  });

  it('se tait sous le seuil ; un stockage bloqué remplace l’alerte de remplissage', () => {
    expect(renderToStaticMarkup(<StorageFillAlertView alert={{ level: null }} admin />)).toBe('');
    const blocked = renderToStaticMarkup(
      <HomeAlerts blocked config="loading" plans="loading" listed={[]} />,
    );
    expect(blocked).toContain('alert-error');
  });
});

describe('navigation', () => {
  it('ouvre Stockage sous Sources, pour les administrateurs seulement', () => {
    expect(screenFor('#/stockage', true)).toBe('storage');
    expect(screenFor('#/stockage', false)).toBe('forbidden');
    expect(navEntries('storage', true).find((e) => e.current)?.label).toBe('Sources');
  });
});

describe('journal d’audit', () => {
  it('donne anciennes et nouvelles valeurs de la capacité', () => {
    const t = targetView(
      { resource: 'storage', target: 'before=4000000000000/80;after=none/85' },
      null,
    );
    expect(t.name).toBe('Capacité de stockage modifiée');
    expect(plain(t.secondary ?? '')).toBe('4,00 To, seuil 80 % → sans capacité, seuil 85 %');
  });
});

describe('graphique', () => {
  it('cale l’axe sur la capacité et résume la période', () => {
    expect(axisMax([2.62e12], 4e12)).toBe(4e12);
    expect(axisMax([2.62e12], null)).toBe(3e12);
    const points = [
      { day: '2026-10-31', totalBytes: 2e12 },
      { day: '2026-11-30', totalBytes: 4e12 },
    ];
    expect(chartPoints(points, 4e12)).toBe('0.0,100.0 600.0,0.0');
    expect(plain(chartSummary(points))).toBe('De 2,00 To à 4,00 To en 30 jours');
  });
});
