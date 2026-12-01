import { describe, expect, it } from 'vitest';
import {
  dayNumber,
  dayOfNumber,
  growthPerDay,
  percentText,
  signedBytesText,
  storageBreakdown,
  storageBytesText,
  storageForecast,
  storageReportLine,
  type StorageMeasure,
} from './storage-usage.js';

const TODAY = '2026-11-30';
const GO = 1e9;
const TO = 1e12;
/** Espaces insécables rendus ordinaires, pour comparer au texte de la maquette. */
const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

/** `count` mesures quotidiennes jusqu'à `last`, de `perDay` octets par jour, finissant à `end`. */
function series(count: number, end: number, perDay: number, last = TODAY): StorageMeasure[] {
  const lastN = dayNumber(last);
  return Array.from({ length: count }, (_, i) => {
    const ago = count - 1 - i;
    const total = end - ago * perDay;
    return {
      day: dayOfNumber(lastN - ago),
      totalBytes: total,
      byService: { mail: total, onedrive: 0, sharepoint: 0, other: 0 },
      byPlan: {},
    };
  });
}

describe('growthPerDay', () => {
  it('donne la pente des moindres carrés, en octets par jour', () => {
    const points = series(31, 2.62 * TO, 6 * GO).map((m) => ({
      day: m.day,
      bytes: m.totalBytes,
    }));
    expect(growthPerDay(points)).toBeCloseTo(6 * GO, 0);
  });

  it('tient compte des jours manquants : la date compte, pas le rang', () => {
    const points = [0, 1, 2, 5, 6, 9, 10].map((d) => ({
      day: dayOfNumber(dayNumber(TODAY) - 10 + d),
      bytes: 1000 + d * 50,
    }));
    expect(growthPerDay(points)).toBeCloseTo(50, 6);
  });

  it('ne tranche pas sous 7 mesures', () => {
    const points = series(6, TO, GO).map((m) => ({ day: m.day, bytes: m.totalBytes }));
    expect(growthPerDay(points)).toBeNull();
  });
});

describe('storageForecast', () => {
  it('estime la saturation et le seuil sur les 30 derniers jours (exemple de la maquette)', () => {
    const f = storageForecast(
      series(91, 2.62 * TO, 6 * GO),
      { capacityBytes: 4 * TO, thresholdPct: 80 },
      TODAY,
    )!;
    expect(f.usedBytes).toBe(2.62 * TO);
    expect(Math.round(f.percent!)).toBe(66);
    expect(f.level).toBe('ok');
    expect(f.growth30).toBeCloseTo(6 * GO, 0);
    expect(f.saturation).toEqual({ kind: 'date', day: '2027-07-18', days: 230 });
    expect(f.threshold).toEqual({ kind: 'date', day: '2027-03-07', days: 97 });
    expect(f.availableFrom).toBeNull();
    expect(f.stale).toBe(false);
  });

  it('ne lit que les 30 derniers jours pour les dates, même si 90 jours sont mesurés', () => {
    // 60 jours plats, puis 31 jours à +6 Go/jour.
    const flat = series(60, 2.44 * TO, 0, dayOfNumber(dayNumber(TODAY) - 31));
    const f = storageForecast(
      [...flat, ...series(31, 2.62 * TO, 6 * GO)],
      { capacityBytes: 4 * TO, thresholdPct: 80 },
      TODAY,
    )!;
    expect(f.growth30).toBeCloseTo(6 * GO, 0);
    expect(f.growth90!).toBeLessThan(f.growth30!);
    expect(f.saturation).toEqual({ kind: 'date', day: '2027-07-18', days: 230 });
  });

  it('passe en alerte au seuil, et dit « plein » à 100 %', () => {
    const settings = { capacityBytes: 3.2 * TO, thresholdPct: 80 };
    const warning = storageForecast(series(31, 2.62 * TO, 6 * GO), settings, TODAY)!;
    expect(warning.level).toBe('warning');
    expect(warning.threshold).toEqual({ kind: 'reached' });
    expect(warning.saturation).toEqual({ kind: 'date', day: '2027-03-07', days: 97 });
    const full = storageForecast(series(31, 3.3 * TO, 6 * GO), settings, TODAY)!;
    expect(full.level).toBe('full');
    expect(full.saturation).toEqual({ kind: 'reached' });
  });

  it('sans capacité : ni pourcentage, ni seuil, ni date, ni alerte ; la croissance reste', () => {
    const f = storageForecast(
      series(31, 2.62 * TO, 6 * GO),
      { capacityBytes: null, thresholdPct: 80 },
      TODAY,
    )!;
    expect(f).toMatchObject({ percent: null, level: null, saturation: null, threshold: null });
    expect(f.growth30).toBeCloseTo(6 * GO, 0);
  });

  it('sous 7 mesures : pas de croissance, la date de disponibilité', () => {
    const f = storageForecast(
      series(3, TO, GO),
      { capacityBytes: 4 * TO, thresholdPct: 80 },
      TODAY,
    )!;
    expect(f).toMatchObject({ growth30: null, saturation: null, availableFrom: '2026-12-04' });
  });

  it('stable ou en baisse : aucune date ; au-delà de 2 ans : pas de date précise', () => {
    const settings = { capacityBytes: 4 * TO, thresholdPct: 80 };
    expect(storageForecast(series(31, TO, -GO), settings, TODAY)!.saturation).toEqual({
      kind: 'stable',
    });
    expect(storageForecast(series(31, TO, GO), settings, TODAY)!.saturation).toEqual({
      kind: 'far',
    });
  });

  it("signale une mesure de plus de 2 jours, et n'existe pas sans mesure", () => {
    const settings = { capacityBytes: null, thresholdPct: 80 };
    expect(storageForecast(series(10, TO, GO, '2026-11-27'), settings, TODAY)!.stale).toBe(true);
    expect(storageForecast(series(10, TO, GO, '2026-11-28'), settings, TODAY)!.stale).toBe(false);
    expect(storageForecast([], settings, TODAY)).toBeNull();
  });
});

describe('storageBreakdown', () => {
  it('donne volume et variation sur 30 jours ; ce qu’aucun plan connu ne couvre va à « Autres données »', () => {
    const measure = (day: string, a: number, gone: number, total: number): StorageMeasure => ({
      day,
      totalBytes: total,
      byService: { mail: total - 10, onedrive: 0, sharepoint: 0, other: 10 },
      byPlan: { a, gone },
    });
    const rows = storageBreakdown(
      [
        measure('2026-10-01', 1, 1, 50),
        measure('2026-10-31', 60, 5, 80),
        measure(TODAY, 100, 5, 130),
      ],
      [{ id: 'a', name: 'Plan A' }],
    );
    expect(rows.services[0]).toEqual({ service: 'mail', bytes: 120, change30: 50 });
    expect(rows.plans).toEqual([
      { planId: 'a', name: 'Plan A', bytes: 100, change30: 40 },
      { planId: null, name: null, bytes: 30, change30: 10 },
    ]);
    expect(rows.changeSince).toBeNull();
  });

  it('fait partir de 0 un plan absent de la mesure de départ, même après 30 jours (#726)', () => {
    const measure = (day: string, byPlan: Record<string, number>): StorageMeasure => ({
      day,
      totalBytes: 100,
      byService: { mail: 100, onedrive: 0, sharepoint: 0, other: 0 },
      byPlan,
    });
    const rows = storageBreakdown(
      [measure('2026-10-31', {}), measure(TODAY, { late: 40 })],
      [{ id: 'late', name: 'Plan récent' }],
    );
    expect(rows.changeSince).toBeNull();
    // Le plan a pris 40 à « Autres données » : la somme des variations reste 0.
    expect(rows.plans).toEqual([
      { planId: 'late', name: 'Plan récent', bytes: 40, change30: 40 },
      { planId: null, name: null, bytes: 60, change30: -40 },
    ]);
  });

  it('garde la ligne d’un plan absent de la dernière mesure, au volume inconnu, à sa place (#700)', () => {
    const measure = (day: string, a: number, total: number): StorageMeasure => ({
      day,
      totalBytes: total,
      byService: { mail: total, onedrive: 0, sharepoint: 0, other: 0 },
      byPlan: { a },
    });
    const rows = storageBreakdown(
      [measure('2026-10-31', 60, 80), measure(TODAY, 100, 130)],
      [
        { id: 'new', name: 'Créé après la mesure' },
        { id: 'a', name: 'Plan A' },
      ],
    );
    expect(rows.plans).toEqual([
      { planId: 'new', name: 'Créé après la mesure', bytes: null, change30: null },
      { planId: 'a', name: 'Plan A', bytes: 100, change30: 40 },
      // Le plan non mesuré n'ôte rien : « Autres données » = total − plans mesurés.
      { planId: null, name: null, bytes: 30, change30: 10 },
    ]);
  });

  it('donne la variation depuis la première mesure tant qu’elles ne remontent pas à 30 jours (#726)', () => {
    const measure = (day: string, a: number): StorageMeasure => ({
      day,
      totalBytes: a + 5,
      byService: { mail: a, onedrive: 0, sharepoint: 0, other: 5 },
      byPlan: { a },
    });
    const rows = storageBreakdown(
      [measure('2026-11-26', 60), measure(TODAY, 100)],
      [{ id: 'a', name: 'Plan A' }],
    );
    expect(rows.changeSince).toBe('2026-11-26');
    expect(rows.services[0]).toEqual({ service: 'mail', bytes: 100, change30: 40 });
    // Rien n'a changé : 0, pas « — ».
    expect(rows.services[3]).toEqual({ service: 'other', bytes: 5, change30: 0 });
    expect(rows.plans).toEqual([
      { planId: 'a', name: 'Plan A', bytes: 100, change30: 40 },
      { planId: null, name: null, bytes: 5, change30: 0 },
    ]);
  });
});

describe('textes', () => {
  it('écrit les volumes comme la maquette', () => {
    expect(plain(storageBytesText(2.62 * TO))).toBe('2,62 To');
    expect(plain(storageBytesText(940 * GO))).toBe('940 Go');
    expect(plain(storageBytesText(4.5 * GO))).toBe('4,5 Go');
    // Une variation garde une décimale sous 100 Go (#726).
    expect(plain(signedBytesText(12.6 * GO))).toBe('+12,6 Go');
    expect(plain(signedBytesText(180 * GO))).toBe('+180 Go');
    expect(plain(signedBytesText(10 * GO))).toBe('+10 Go');
    expect(plain(signedBytesText(99.94 * GO))).toBe('+99,9 Go');
    expect(plain(signedBytesText(100 * GO))).toBe('+100 Go');
    expect(plain(signedBytesText(-12.6 * GO))).toBe('-12,6 Go');
    expect(plain(signedBytesText(-5 * GO))).toBe('-5 Go');
    expect(plain(signedBytesText(0))).toBe('+0 Mo');
    expect(plain(percentText(81.9))).toBe('82 %');
    expect(plain(percentText(99.7))).toBe('99 %');
  });

  it('écrit la ligne du rapport, avec ⚠ au seuil', () => {
    const settings = { capacityBytes: 3.2 * TO, thresholdPct: 80 };
    const warning = storageForecast(series(31, 2.62 * TO, 6 * GO), settings, TODAY)!;
    expect(plain(storageReportLine(warning))).toBe(
      'Stockage : ⚠ 82 % (2,62 To sur 3,20 To) · seuil 80 % · saturation le 07/03/2027',
    );
    const unset = { capacityBytes: null, thresholdPct: 80 };
    expect(plain(storageReportLine(storageForecast(series(3, 2.62 * TO, 0), unset, TODAY)!))).toBe(
      'Stockage : 2,62 To occupés',
    );
  });
});
