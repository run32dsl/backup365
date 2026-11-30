import { useEffect, useMemo, type Ref } from 'react';
import {
  COMPLIANCE_LABELS as L,
  generatedSentence,
  type DossierFile,
  type DossierResult,
} from '../compliance.js';
import { Alert, Button } from '../ui/index.js';

const LABELS: Record<DossierFile['kind'], string> = {
  html: L.html,
  plans: L.plansCsv,
  accesses: L.accessCsv,
};

/**
 * Résultat : les trois fichiers à télécharger (adresses locales du navigateur, jamais conservées
 * par la console), l'état du journal d'audit, puis le lien vers le journal et « Fermer ».
 */
export function ResultView({
  result,
  titleRef,
  onClose,
}: {
  result: DossierResult;
  titleRef: Ref<HTMLHeadingElement>;
  onClose: () => void;
}) {
  const links = useMemo(
    () =>
      result.files.map((f) => ({
        ...f,
        url: URL.createObjectURL(new Blob([f.content], { type: f.type })),
      })),
    [result],
  );
  useEffect(
    () => () => {
      for (const l of links) URL.revokeObjectURL(l.url);
    },
    [links],
  );
  const { ok, brokenAt } = result.integrity;
  const [html, ...csv] = links;
  const link = (l: (typeof links)[number], variant: 'primary' | 'secondary') => (
    <a key={l.kind} className={`btn btn-${variant}`} href={l.url} download={l.name}>
      {LABELS[l.kind]}
    </a>
  );
  return (
    <div className="wizard compliance-result">
      <h3 ref={titleRef} tabIndex={-1} className={ok ? 'compliance-ok' : 'compliance-broken'}>
        <span aria-hidden="true">{ok ? '✔ ' : '✖ '}</span>
        {ok ? generatedSentence(result.generatedAt) : L.brokenTitle}
      </h3>
      {ok ? (
        <p>{result.integrity.sentence}</p>
      ) : (
        <Alert tone="error">
          {generatedSentence(result.generatedAt)}. Première anomalie : entrée n° {brokenAt}.{' '}
          {L.brokenHelp}
        </Alert>
      )}
      <div className="compliance-downloads">
        {html && link(html, 'primary')}
        <div className="compliance-csv">{csv.map((l) => link(l, 'secondary'))}</div>
      </div>
      <p>{L.personal}</p>
      <p>{L.notKept}</p>
      <div className="wizard-actions">
        <a className="btn btn-secondary" href="#/audit">
          {L.auditLink}
        </a>
        <Button variant="secondary" onClick={onClose}>
          {L.close}
        </Button>
      </div>
    </div>
  );
}
