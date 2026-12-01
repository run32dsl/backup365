import { growthText, percentText, storageBytesText, type StorageForecast } from '@backup365/core';
import type { ReactNode } from 'react';
import {
  STORAGE_LABELS,
  availableText,
  estimatesFromText,
  levelTitle,
  observedText,
  projectionText,
  staleText,
  thresholdLine,
  thresholdPassedText,
} from '../storage.js';
import { Alert } from '../ui/index.js';

const LEVEL_WORDS = {
  ok: { icon: '✔', text: 'Sous le seuil' },
  warning: { icon: '⚠', text: 'Au-dessus du seuil' },
  full: { icon: '✖', text: 'Plein' },
} as const;

/** Alertes en tête de page : plein (erreur) ou seuil dépassé, puis mesure ancienne. */
export function StorageAlerts({ forecast }: { forecast: StorageForecast }) {
  const f = forecast;
  return (
    <>
      {f.level === 'full' && (
        <Alert tone="error" title={STORAGE_LABELS.fullTitle}>
          {STORAGE_LABELS.fullText}
        </Alert>
      )}
      {f.level === 'warning' && f.percent !== null && (
        <Alert tone="warning" title={levelTitle(f.percent)}>
          {`${thresholdPassedText(f.thresholdPct)} ${STORAGE_LABELS.warningText}`}
        </Alert>
      )}
      {f.stale && <Alert tone="warning">{staleText(f.measuredDay)}</Alert>}
    </>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="overview-card" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * Les trois réponses en tête : occupation, croissance moyenne, saturation estimée. Sans
 * estimation, « Croissance moyenne » donne la variation observée depuis `observed.day` (#726).
 */
export function StorageSummary({
  forecast,
  observed,
}: {
  forecast: StorageForecast;
  observed?: { day: string; bytes: number };
}) {
  const f = forecast;
  const from = f.availableFrom ?? f.measuredDay;
  const capacity = f.capacityBytes;
  const level = f.level ? LEVEL_WORDS[f.level] : null;
  const threshold = thresholdLine(f.threshold, f.thresholdPct);
  return (
    <div className="storage-summary">
      <Card id="storage-occupation" title={STORAGE_LABELS.occupation}>
        <p className="storage-figure">
          {capacity === null
            ? `${storageBytesText(f.usedBytes)} occupés`
            : `${storageBytesText(f.usedBytes)} sur ${storageBytesText(capacity)}`}
        </p>
        {level && f.percent !== null && (
          <p className={`storage-level storage-level-${f.level}`}>
            {percentText(f.percent)} <span aria-hidden="true">{level.icon}</span> {level.text}
          </p>
        )}
      </Card>
      <Card id="storage-growth" title={STORAGE_LABELS.growth}>
        {f.growth30 === null ? (
          <>
            {observed && (
              <p className="storage-figure">{observedText(observed.bytes, observed.day)}</p>
            )}
            <p className="storage-note">{estimatesFromText(from)}</p>
          </>
        ) : (
          <>
            <p className="storage-figure">30 jours : {growthText(f.growth30)}</p>
            {f.growth90 !== null && <p>90 jours : {growthText(f.growth90)}</p>}
          </>
        )}
      </Card>
      <Card id="storage-saturation" title={STORAGE_LABELS.saturation}>
        {capacity === null ? (
          <p>{STORAGE_LABELS.noCapacity}</p>
        ) : f.saturation === null ? (
          <p>{availableText(from)}</p>
        ) : (
          <>
            <p className="storage-figure">{projectionText(f.saturation)}</p>
            {threshold && <p>{threshold}</p>}
            <p className="storage-note">{STORAGE_LABELS.note}</p>
          </>
        )}
      </Card>
    </div>
  );
}
