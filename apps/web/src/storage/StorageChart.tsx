import { storageBytesText, storageDayText } from '@backup365/core';
import { useId } from 'react';

const WIDTH = 600;
const HEIGHT = 200;

/** Haut de l'axe : la capacité (ou le maximum mesuré), arrondi à l'unité de son affichage. */
export function axisMax(values: readonly number[], capacity: number | null): number {
  const top = Math.max(capacity ?? 0, ...values, 1);
  const unit = top >= 1e12 ? 1e12 : top >= 1e9 ? 1e9 : 1e6;
  // Sans capacité, un peu de marge au-dessus de la courbe.
  return Math.ceil((capacity === null ? top * 1.1 : top) / unit) * unit;
}

/** « De 2,44 à 2,62 To en 30 jours » : le résumé lu par les lecteurs d'écran. */
export function chartSummary(points: readonly { day: string; totalBytes: number }[]): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return '';
  const days = Math.round((Date.parse(last.day) - Date.parse(first.day)) / 86_400_000);
  return `De ${storageBytesText(first.totalBytes)} à ${storageBytesText(last.totalBytes)} en ${days} jours`;
}

/** Abscisses et ordonnées (dans le repère du SVG) de chaque mesure. */
export function chartPoints(
  points: readonly { day: string; totalBytes: number }[],
  max: number,
): string {
  const first = Date.parse(points[0]?.day ?? '');
  const last = Date.parse(points.at(-1)?.day ?? '');
  const span = Math.max(1, last - first);
  return points
    .map((p) => {
      const x = ((Date.parse(p.day) - first) / span) * WIDTH;
      const y = HEIGHT - (p.totalBytes / max) * HEIGHT;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

/**
 * Évolution de la place occupée : courbe épaisse, capacité en trait plein fin, seuil en tirets.
 * Les libellés sont en HTML (lisibles à 390 px et à 200 %), aucune information au survol.
 */
export function StorageChart({
  points,
  capacity,
  thresholdPct,
}: {
  points: readonly { day: string; totalBytes: number }[];
  capacity: number | null;
  thresholdPct: number;
}) {
  const titleId = useId();
  const descId = useId();
  const max = axisMax(
    points.map((p) => p.totalBytes),
    capacity,
  );
  const yOf = (bytes: number) => (HEIGHT - (bytes / max) * HEIGHT).toFixed(1);
  const threshold = capacity === null ? null : (capacity * thresholdPct) / 100;
  return (
    <div className="storage-chart">
      <div className="storage-chart-plot">
        <div className="storage-chart-y" aria-hidden="true">
          <span>{storageBytesText(max)}</span>
          <span>0</span>
        </div>
        <svg
          role="img"
          aria-labelledby={titleId}
          aria-describedby={descId}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
        >
          <title id={titleId}>Évolution de la place occupée</title>
          <desc id={descId}>{chartSummary(points)}</desc>
          <line className="storage-axis" x1="0" y1={HEIGHT} x2={WIDTH} y2={HEIGHT} />
          {capacity !== null && (
            <line
              className="storage-capacity"
              x1="0"
              x2={WIDTH}
              y1={yOf(capacity)}
              y2={yOf(capacity)}
            />
          )}
          {threshold !== null && (
            <line
              className="storage-threshold"
              x1="0"
              x2={WIDTH}
              y1={yOf(threshold)}
              y2={yOf(threshold)}
            />
          )}
          <polyline className="storage-used" points={chartPoints(points, max)} />
        </svg>
      </div>
      <div className="storage-chart-x" aria-hidden="true">
        <span>{points[0] ? storageDayText(points[0].day).slice(0, 5) : ''}</span>
        <span>{points.at(-1) ? storageDayText(points.at(-1)!.day).slice(0, 5) : ''}</span>
      </div>
      <ul className="storage-legend">
        <li>
          <span className="storage-key storage-key-used" aria-hidden="true" /> Occupé
        </li>
        {capacity !== null && (
          <li>
            <span className="storage-key storage-key-capacity" aria-hidden="true" /> Capacité (
            {storageBytesText(capacity)})
          </li>
        )}
        {threshold !== null && (
          <li>
            <span className="storage-key storage-key-threshold" aria-hidden="true" /> Seuil d’alerte
            ({thresholdPct} %)
          </li>
        )}
      </ul>
    </div>
  );
}
