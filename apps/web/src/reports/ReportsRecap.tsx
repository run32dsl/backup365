import { useEffect, useRef } from 'react';
import { REPORT_SEPARATOR, reportCountLines, type ReportCounts } from '@backup365/core';
import { REPORT_LABELS, recapLines, type ReportSettings } from '../reports.js';
import { Alert, Button, WizardActions } from '../ui/index.js';

/**
 * Aperçu du prochain rapport : les compteurs actuels (ceux de Plans de protection et d'État des
 * sources), mis en forme par la même fonction que le mail. Chaque ligne ne passe à la ligne
 * qu'entre deux éléments séparés par « · ».
 */
export function ReportPreview({ counts }: { counts: ReportCounts }) {
  return (
    <div className="report-sample">
      {reportCountLines(counts).map((line, n) => (
        <p key={n}>
          {line.split(REPORT_SEPARATOR).map((part, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              <span className="report-part">{part}</span>
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** Étape 3 : récapitulatif en langage clair, puis « Modifier » ou « Enregistrer ». */
export function ReportsRecap({
  settings,
  preview,
  saving,
  error,
  onSave,
  onEdit,
}: {
  settings: ReportSettings;
  /** Compteurs du prochain rapport, pour la fréquence choisie. */
  preview: ReportCounts;
  saving: boolean;
  error: string | null;
  onSave: () => void;
  onEdit: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const lines =
    settings.recipients.length === 0
      ? ['Aucun destinataire : les rapports et les alertes seront désactivés.']
      : recapLines(settings);
  const empty = preview.plans.total === 0 && preview.runs === 0;
  return (
    <section className="reports-recap" aria-labelledby="reports-recap-title">
      <h2 id="reports-recap-title" ref={title} tabIndex={-1}>
        Vérifier avant d’enregistrer
      </h2>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {settings.recipients.length > 0 &&
        (empty ? (
          <Alert tone="info">{REPORT_LABELS.noPlan}</Alert>
        ) : (
          <>
            <p>{REPORT_LABELS.preview}</p>
            <ReportPreview counts={preview} />
          </>
        ))}
      {error && <Alert tone="error">{error}</Alert>}
      <WizardActions
        back={
          <Button variant="secondary" onClick={onEdit}>
            Modifier
          </Button>
        }
      >
        <Button busy={saving} onClick={onSave}>
          Enregistrer
        </Button>
      </WizardActions>
    </section>
  );
}
