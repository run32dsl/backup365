import type { ObjectLock, StatusReport } from '@backup365/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PlanItem } from './plans.js';
import { OBJECT_LOCK, ObjectLockSection, unlockedPlans } from './status/ObjectLock.js';
import { StatusView } from './StatusView.js';
import { HomeAlerts } from './StorageBlocked.js';

const report: StatusReport = {
  generatedAt: '2026-11-30T12:00:00.000Z',
  maxAgeHours: 26,
  alertCount: 0,
  rows: [],
};
/** Texte de la section « Protection du stockage » de la page Sources, sans balises. */
const storageText = (objectLock: ObjectLock | null) =>
  (
    renderToStaticMarkup(
      <StatusView state={{ ...report, storage: { conditionalWrites: 'supported', objectLock } }} />,
    ).split('aria-labelledby="storage-title">')[1] ?? ''
  ).replace(/<[^>]+>/gu, ' ');

const JARGON = /object lock|S3|bucket|governance|compliance|rétention par défaut/iu;

describe('Sources page: is the storage locking the backups? (#652)', () => {
  it('says the lock is active, for how long, and who can lift it', () => {
    const compliance = storageText({ state: 'active', days: 30, mode: 'compliance' });
    expect(compliance).toContain(OBJECT_LOCK.heading);
    expect(compliance).toContain('Actif');
    expect(compliance).toContain('verrouillée pendant 30 jours');
    expect(compliance).toContain(OBJECT_LOCK.compliance);
    const governance = storageText({ state: 'active', days: 1, mode: 'governance' });
    expect(governance).toContain('pendant 1 jour après');
    expect(governance).toContain(OBJECT_LOCK.governance);
    expect(governance).not.toContain(OBJECT_LOCK.risk);
  });

  it('warns of the consequence when nothing is locked, whatever the reason', () => {
    for (const [lock, cause] of [
      [{ state: 'off' }, OBJECT_LOCK.off],
      [{ state: 'no_retention' }, OBJECT_LOCK.noRetention],
    ] as const) {
      const text = storageText(lock);
      expect(text).toContain(OBJECT_LOCK.offTitle);
      expect(text).toContain(cause);
      expect(text).toContain(OBJECT_LOCK.risk);
    }
  });

  it('does not guess when the lock is unknown', () => {
    const text = storageText(null);
    expect(text).toContain(OBJECT_LOCK.unknown);
    expect(text).not.toContain(OBJECT_LOCK.offTitle);
  });

  it('points to the guide inside the warning only, without file path, jargon nor address (#663)', () => {
    const states: (ObjectLock | null)[] = [
      { state: 'active', days: 30, mode: 'compliance' },
      { state: 'active', days: 7, mode: 'governance' },
      { state: 'off' },
      { state: 'no_retention' },
      null,
    ];
    for (const lock of states) {
      const html = renderToStaticMarkup(<ObjectLockSection lock={lock} />);
      const text = html.replace(/<[^>]+>/gu, ' ');
      expect(text).not.toContain('docs/installation.md');
      expect(text).not.toMatch(/https?:/u);
      expect(text).not.toMatch(JARGON);
      const warning = lock?.state === 'off' || lock?.state === 'no_retention';
      expect(text.includes('guide d’installation')).toBe(warning);
      // Pas de paragraphe détaché : le renvoi est dans le corps de l'alerte, rien après elle.
      expect(html).not.toContain('field-help');
      if (warning) {
        const body = html.split('class="alert-text">')[1]?.split('</span>')[0] ?? '';
        expect(body).toContain(
          'Prévenez l’exploitant du serveur : la marche à suivre est dans son guide d’installation, section «\xa0Sauvegardes inaltérables\xa0».',
        );
      }
    }
  });
});

const plan = (name: string, requireLock?: boolean): PlanItem => ({
  id: name,
  name,
  scope: 'all',
  dataTypes: ['mail'],
  rpoHours: 24,
  retentionDays: 365,
  createdAt: '2026-11-01T08:00:00.000Z',
  compliance: { state: 'compliant', lastSuccessAt: null, lastRestorePointAt: null },
  running: false,
  lastRun: null,
  ...(requireLock === undefined ? {} : { requireLock }),
});

describe('Home: warns when a plan requires the lock the storage does not offer (#652)', () => {
  const linked = { microsoft: { connected: true }, workloads: ['mail'] };
  const home = (plans: PlanItem[], objectLock: ObjectLock | null) =>
    renderToStaticMarkup(
      <HomeAlerts
        blocked={false}
        config={linked}
        plans={plans}
        listed={[]}
        objectLock={objectLock}
      />,
    );

  it('names the plans that require it, and says the backups still run', () => {
    const html = home([plan('Direction', true), plan('Ventes', false)], { state: 'off' });
    expect(html).toContain('alert-warning');
    expect(html).toContain(OBJECT_LOCK.requiredTitle);
    expect(html).toContain('Le plan « Direction » exige');
    expect(html).not.toContain('Ventes');
    expect(html).toContain('Les sauvegardes continuent');
    expect(html).toMatch(/<button[^>]*>Voir la protection du stockage<\/button>/u);
    expect(html).not.toContain('Voir le stockage');
  });

  it('stays silent when the storage locks, when no plan requires it, or when it is unknown', () => {
    expect(
      home([plan('Direction', true)], { state: 'active', days: 30, mode: 'compliance' }),
    ).not.toContain(OBJECT_LOCK.requiredTitle);
    expect(home([plan('Direction'), plan('Ventes', false)], { state: 'no_retention' })).toBe('');
    expect(home([plan('Direction', true)], null)).toBe('');
  });

  it('uses the plural for several plans', () => {
    expect(unlockedPlans([plan('A', true), plan('B', true)], { state: 'no_retention' })).toEqual([
      'A',
      'B',
    ]);
    expect(OBJECT_LOCK.required(['A', 'B'])).toMatch(/^Les plans .* exigent /u);
  });
});
