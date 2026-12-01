import { FORECAST_WINDOW_DAYS, dayNumber, measuresWithin, storageDayText } from '@backup365/core';
import { useCallback, useEffect, useState } from 'react';
import { fetchStatus } from './status.js';
import { STORAGE_LABELS, fetchStorage, measuresSinceText, type StorageView } from './storage.js';
import { CapacityDialog } from './storage/CapacityDialog.js';
import { StorageChart } from './storage/StorageChart.js';
import { StorageAlerts, StorageSummary } from './storage/StorageSummary.js';
import { MeasuresTable, StorageTables } from './storage/StorageTables.js';
import { StorageBlocked, storageBlocked } from './StorageBlocked.js';
import { Alert, Button, ChoiceGroup, EmptyState, SourcesNav } from './ui/index.js';

export type StorageState = StorageView | 'loading' | 'error';

/** Contenu de la page selon l'état : chargement, erreur, vide, ou les mesures. */
export function StorageContent({
  state,
  period,
  onPeriod,
  onRetry,
  measuresOpen = false,
  onMeasures,
}: {
  state: StorageState;
  period: 30 | 90;
  onPeriod: (p: 30 | 90) => void;
  onRetry: () => void;
  /** Tableau « Mesures quotidiennes » ouvert. */
  measuresOpen?: boolean;
  onMeasures?: (open: boolean) => void;
}) {
  if (state === 'loading') return <p role="status">{STORAGE_LABELS.loading}</p>;
  if (state === 'error') {
    return (
      <Alert tone="error" action={<Button onClick={onRetry}>{STORAGE_LABELS.retry}</Button>}>
        {STORAGE_LABELS.loadError}
      </Alert>
    );
  }
  const f = state.forecast;
  if (!f) return <EmptyState>{STORAGE_LABELS.empty}</EmptyState>;
  const points = measuresWithin(state.measures, period);
  // Variation observée sur la fenêtre des estimations (30 jours), tant qu'il n'y en a pas (#726).
  const recent = measuresWithin(state.measures, FORECAST_WINDOW_DAYS);
  const start = recent[0];
  const end = recent.at(-1);
  const observed =
    // Une seule mesure : aucune variation à dire, « +0 Mo » ferait croire à une stabilité mesurée.
    start && end && start !== end
      ? { day: start.day, bytes: end.totalBytes - start.totalBytes }
      : undefined;
  // Historique plus court que la période : le graphique ne remonte qu'à la première mesure.
  const first = measuresWithin(state.measures, Number.POSITIVE_INFINITY)[0];
  const since =
    first && end && dayNumber(first.day) > dayNumber(end.day) - period ? first.day : null;
  return (
    <>
      <StorageAlerts forecast={f} />
      <StorageSummary forecast={f} observed={observed} />
      <section className="storage-evolution" aria-labelledby="storage-evolution">
        <div className="storage-evolution-head">
          <h2 id="storage-evolution">{STORAGE_LABELS.evolution}</h2>
          <ChoiceGroup
            legend="Période"
            name="storage-period"
            value={period}
            options={[
              { value: 30, label: '30 jours' },
              { value: 90, label: '90 jours' },
            ]}
            help={since === null ? undefined : measuresSinceText(since)}
            onChange={onPeriod}
          />
        </div>
        <StorageChart points={points} capacity={f.capacityBytes} thresholdPct={f.thresholdPct} />
        <MeasuresTable
          points={points}
          capacity={f.capacityBytes}
          open={measuresOpen}
          onToggle={onMeasures}
        />
      </section>
      <StorageTables view={state} />
    </>
  );
}

/**
 * Page « Stockage » (Sources, administrateurs) : la place occupée par les sauvegardes, son
 * évolution et la date estimée de saturation. Aucun contenu n'est lu : pas de motif demandé.
 */
export function StoragePage() {
  const [state, setState] = useState<StorageState>('loading');
  const [period, setPeriod] = useState<30 | 90>(30);
  const [measuresOpen, setMeasuresOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [saved, setSaved] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const load = useCallback(() => {
    setState('loading');
    fetchStorage().then(setState, () => setState('error'));
  }, []);
  useEffect(() => {
    load();
    // Un stockage bloqué passe en tête ; la page reste consultable.
    fetchStatus().then(
      (report) => setBlocked(storageBlocked(report)),
      () => undefined,
    );
  }, [load]);
  const view = typeof state === 'object' ? state : null;
  const measured = view?.forecast?.measuredDay;
  return (
    <main tabIndex={-1}>
      <h1>{STORAGE_LABELS.title}</h1>
      <SourcesNav current="storage" admin />
      {blocked && <StorageBlocked />}
      <div className="storage-head">
        <p>
          {STORAGE_LABELS.intro}
          {measured && ` Mesure du ${storageDayText(measured)}.`}
        </p>
        {view && (
          <Button
            onClick={() => {
              setSaved(false);
              setDialog(true);
            }}
          >
            {view.settings.capacityBytes === null
              ? STORAGE_LABELS.setCapacity
              : STORAGE_LABELS.editCapacity}
          </Button>
        )}
      </div>
      <div role="status">{saved && <Alert tone="success">{STORAGE_LABELS.saved}</Alert>}</div>
      <StorageContent
        state={state}
        period={period}
        onPeriod={setPeriod}
        onRetry={load}
        measuresOpen={measuresOpen}
        onMeasures={setMeasuresOpen}
      />
      {view && dialog && (
        <CapacityDialog
          open
          settings={view.settings}
          usedBytes={view.forecast?.usedBytes ?? null}
          onClose={() => setDialog(false)}
          onSaved={() => {
            setDialog(false);
            setSaved(true);
            fetchStorage().then(setState, () => setState('error'));
          }}
        />
      )}
    </main>
  );
}
