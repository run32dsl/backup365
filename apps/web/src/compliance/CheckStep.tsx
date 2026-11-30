import type { Ref } from 'react';
import {
  COMPLIANCE_LABELS as L,
  periodSentence,
  summaryLines,
  totalAccesses,
  type ComplianceSummary,
  type Period,
} from '../compliance.js';
import { quoted } from '../format.js';
import { editHash } from '../plans/api.js';
import { Alert, Button, WIZARD_LABELS, WizardActions } from '../ui/index.js';

export type GenerateProblem =
  { kind: 'failed'; message: string; requestId?: string } | { kind: 'unknown' };

/** Étape 3 : récapitulatif en clair, plans à compléter signalés, puis « Générer le dossier ». */
export function CheckStep({
  period,
  reason,
  summary,
  generating,
  problem,
  titleRef,
  onRetry,
  onBack,
  onGenerate,
}: {
  period: Period;
  reason: string;
  summary: ComplianceSummary | 'loading' | 'error';
  generating: boolean;
  problem: GenerateProblem | null;
  titleRef: Ref<HTMLHeadingElement>;
  onRetry: () => void;
  onBack: () => void;
  onGenerate: () => void;
}) {
  const back = (
    <Button variant="secondary" data-safe onClick={onBack}>
      {WIZARD_LABELS.back}
    </Button>
  );
  return (
    <div className="wizard">
      <h3 ref={titleRef} tabIndex={-1}>
        {L.checkTitle}
      </h3>
      {summary === 'loading' && <p role="status">{L.loading}</p>}
      {summary === 'error' && (
        <Alert tone="error" action={<Button onClick={onRetry}>{L.retry}</Button>}>
          {L.summaryError}
        </Alert>
      )}
      {typeof summary === 'object' && (
        <>
          <p>Vous allez générer le dossier de conformité {periodSentence(period)} :</p>
          <ul>
            {summaryLines(summary).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>{L.noContent}</p>
          <p>
            <strong>Motif :</strong> {reason}
          </p>
          {summary.plans === 0 && <Alert tone="warning">{L.noPlan}</Alert>}
          {totalAccesses(summary) === 0 && <p>{L.noAccess}</p>}
          {summary.missingJustification.length > 0 && (
            <Alert tone="warning" role="status">
              {summary.missingJustification.length === 1
                ? '1 plan sans justification de conservation : '
                : `${summary.missingJustification.length} plans sans justification de conservation : `}
              {summary.missingJustification.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ', '}
                  {quoted(p.name)} <a href={editHash(p.id)}>{L.seePlan}</a>
                </span>
              ))}
            </Alert>
          )}
        </>
      )}
      {problem?.kind === 'failed' && (
        <Alert tone="error">
          {L.failed}
          {problem.requestId && (
            <small className="alert-detail">Référence : {problem.requestId}</small>
          )}
        </Alert>
      )}
      {problem?.kind === 'unknown' && <Alert tone="warning">{L.unknown}</Alert>}
      <WizardActions back={back}>
        {typeof summary === 'object' && (
          <Button busy={generating} onClick={onGenerate}>
            {generating ? L.generating : L.generate}
          </Button>
        )}
      </WizardActions>
    </div>
  );
}
