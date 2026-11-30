import type { StorageSettings } from '@backup365/core';
import { useState } from 'react';
import {
  STORAGE_LABELS,
  UNITS,
  inputOf,
  parseCapacity,
  recapText,
  saveStorageSettings,
  type CapacityInput,
  type CapacityUnit,
} from '../storage.js';
import { Alert, Button, Dialog, FormField } from '../ui/index.js';

/**
 * Boîte « Capacité de stockage » : l'espace réservé, le seuil (replié), le récapitulatif. Un
 * échec d'enregistrement garde la saisie.
 */
export function CapacityDialog({
  open,
  settings,
  usedBytes,
  onClose,
  onSaved,
  save = saveStorageSettings,
}: {
  open: boolean;
  settings: StorageSettings;
  /** Place occupée à la dernière mesure : une capacité plus petite est signalée, sans bloquer. */
  usedBytes: number | null;
  onClose: () => void;
  onSaved: () => void;
  save?: (settings: StorageSettings) => Promise<boolean>;
}) {
  const [input, setInput] = useState<CapacityInput>(() => inputOf(settings));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const parsed = parseCapacity(input);
  const errors: { capacity?: string; threshold?: string } = submitted && !parsed.ok ? parsed : {};
  const below =
    parsed.ok && usedBytes !== null && parsed.settings.capacityBytes < usedBytes
      ? STORAGE_LABELS.belowUsed
      : undefined;
  const patch = (p: Partial<CapacityInput>) => setInput((i) => ({ ...i, ...p }));
  const submit = async (next: StorageSettings) => {
    setBusy(true);
    setFailed(false);
    const ok = await save(next).catch(() => false);
    setBusy(false);
    if (ok) onSaved();
    else setFailed(true);
  };
  return (
    <Dialog open={open} title={STORAGE_LABELS.dialog} onClose={onClose}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(true);
          if (parsed.ok) void submit(parsed.settings);
        }}
      >
        <FormField
          label={STORAGE_LABELS.capacityField}
          inputMode="decimal"
          autoComplete="off"
          value={input.amount}
          help={below ?? STORAGE_LABELS.capacityHelp}
          error={errors.capacity}
          onChange={(e) => patch({ amount: e.currentTarget.value })}
          adornment={() => (
            <select
              aria-label={STORAGE_LABELS.unit}
              value={input.unit}
              onChange={(e) => patch({ unit: e.currentTarget.value as CapacityUnit })}
            >
              {Object.keys(UNITS).map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          )}
        />
        <details className="storage-advanced" open={errors.threshold ? true : undefined}>
          <summary>{STORAGE_LABELS.advanced}</summary>
          <FormField
            label={STORAGE_LABELS.thresholdField}
            inputMode="numeric"
            autoComplete="off"
            value={input.threshold}
            error={errors.threshold}
            onChange={(e) => patch({ threshold: e.currentTarget.value })}
          />
        </details>
        {parsed.ok && (
          <p className="storage-recap">
            {recapText(parsed.settings.capacityBytes, parsed.settings.thresholdPct)}
          </p>
        )}
        <p className="field-help">{STORAGE_LABELS.audit}</p>
        {failed && <Alert tone="error">{STORAGE_LABELS.saveError}</Alert>}
        <div className="button-row dialog-actions">
          {settings.capacityBytes !== null && (
            <Button
              type="button"
              variant="secondary"
              className="storage-remove"
              busy={busy}
              onClick={() => {
                void submit({ capacityBytes: null, thresholdPct: settings.thresholdPct });
              }}
            >
              {STORAGE_LABELS.remove}
            </Button>
          )}
          <Button type="button" variant="secondary" data-safe onClick={onClose}>
            {STORAGE_LABELS.cancel}
          </Button>
          <Button type="submit" busy={busy}>
            {STORAGE_LABELS.save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
