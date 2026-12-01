import { percentText, signedBytesText, storageBytesText, storageDayText } from '@backup365/core';
import { SERVICE_LABELS, STORAGE_LABELS, changeHeader, type StorageView } from '../storage.js';
import { DataTable, type Column } from '../ui/index.js';

interface Row {
  key: string;
  label: string;
  /** `null` : plan sans mesure, « non mesuré ». */
  bytes: number | null;
  change30: number | null;
  total?: boolean;
}

/** Total des lignes mesurées : un plan « non mesuré » ne compte pas (#700). */
function sum(rows: readonly Row[]) {
  const measured = rows.filter((r) => r.bytes !== null);
  return {
    bytes: measured.reduce((a, r) => a + (r.bytes ?? 0), 0),
    change30: measured.every((r) => r.change30 !== null)
      ? measured.reduce((a, r) => a + (r.change30 ?? 0), 0)
      : null,
  };
}

function columns(first: string, change: string): Column<Row>[] {
  return [
    {
      key: 'label',
      header: first,
      rowHeader: true,
      cell: (r) => (r.total ? <strong>{r.label}</strong> : r.label),
    },
    {
      key: 'bytes',
      header: 'Volume',
      className: 'num nowrap',
      cell: (r) =>
        r.bytes === null ? (
          <span className="cell-muted">{STORAGE_LABELS.unmeasured}</span>
        ) : (
          storageBytesText(r.bytes)
        ),
    },
    {
      key: 'change',
      header: change,
      className: 'num nowrap',
      cell: (r) => (r.change30 === null ? '—' : signedBytesText(r.change30)),
    },
  ];
}

function BreakdownTable({
  title,
  first,
  change,
  rows,
}: {
  title: string;
  first: string;
  change: string;
  rows: Row[];
}) {
  const all = [...rows, { key: 'total', label: STORAGE_LABELS.total, total: true, ...sum(rows) }];
  return (
    <section className="storage-table">
      <h2>{title}</h2>
      <DataTable
        caption={title}
        hideCaption
        className="table-keep"
        columns={columns(first, change)}
        rows={all}
        rowKey={(r) => r.key}
        rowClassName={(r) => (r.total ? 'row-total' : undefined)}
      />
    </section>
  );
}

/** « Par service » et « Par plan de protection », côte à côte si la place suffit. */
export function StorageTables({ view }: { view: StorageView }) {
  const services: Row[] = view.services.map((s) => ({
    key: s.service,
    label: SERVICE_LABELS[s.service],
    bytes: s.bytes,
    change30: s.change30,
  }));
  const plans: Row[] = view.plans.map((p) => ({
    key: p.planId ?? 'other',
    label: p.name ?? STORAGE_LABELS.other,
    bytes: p.bytes,
    change30: p.change30,
  }));
  // Moins de 30 jours de mesures : « Depuis le 27/11 », variation depuis la première (#726).
  const change = changeHeader(view.changeSince);
  return (
    <div className="storage-tables">
      <BreakdownTable
        title={STORAGE_LABELS.byService}
        first="Service"
        change={change}
        rows={services}
      />
      <BreakdownTable title={STORAGE_LABELS.byPlan} first="Plan" change={change} rows={plans} />
    </div>
  );
}

/**
 * « Voir les mesures en tableau » : toutes les valeurs du graphique, de la plus récente à la plus
 * ancienne. Deux ou trois colonnes sans action : reste un tableau sous 900 px (#692). Ouvert, le
 * lien dit « Masquer les mesures en tableau » (#726).
 */
export function MeasuresTable({
  points,
  capacity,
  open = false,
  onToggle,
}: {
  points: readonly { day: string; totalBytes: number }[];
  capacity: number | null;
  open?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const rows = [...points].reverse();
  const cols: Column<(typeof rows)[number]>[] = [
    {
      key: 'day',
      header: 'Date',
      rowHeader: true,
      // Dans un `span` : l'en-tête de ligne remet `white-space: normal` (« 01/12/ » puis « 2026 »).
      cell: (p) => <span className="nowrap">{storageDayText(p.day)}</span>,
    },
    {
      key: 'used',
      header: 'Place occupée',
      className: 'num nowrap',
      cell: (p) => storageBytesText(p.totalBytes),
    },
  ];
  if (capacity !== null) {
    cols.push({
      key: 'share',
      header: 'Part de la capacité',
      className: 'num nowrap',
      cell: (p) => percentText((p.totalBytes / capacity) * 100),
    });
  }
  return (
    <details
      className="storage-measures"
      open={open}
      onToggle={(e) => onToggle?.(e.currentTarget.open)}
    >
      <summary aria-expanded={open}>
        {open ? STORAGE_LABELS.hideTable : STORAGE_LABELS.seeTable}
      </summary>
      <DataTable
        caption="Mesures quotidiennes"
        className="table-keep"
        columns={cols}
        rows={rows}
        rowKey={(p) => p.day}
      />
    </details>
  );
}
