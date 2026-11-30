import { useCallback, useEffect, useRef, useState } from 'react';
import {
  COMPLIANCE_LABELS as L,
  fetchComplianceSummary,
  generateDossier,
  last12Months,
  type ComplianceSummary,
  type DossierResult,
  type Period,
} from './compliance.js';
import { CheckStep, type GenerateProblem } from './compliance/CheckStep.js';
import { PeriodStep, type PeriodDraft } from './compliance/PeriodStep.js';
import { ComplianceReasonStep } from './compliance/ReasonStep.js';
import { ResultView } from './compliance/ResultView.js';
import { SettingsNav, Steps } from './ui/index.js';

type Step = 1 | 2 | 3 | 'result';

/**
 * Réglages, vue « Conformité » (`#/conformite`, administrateurs) : période, motif, vérification,
 * puis génération du dossier de conformité (un HTML imprimable et deux CSV) par le serveur.
 */
export function CompliancePage({ now = new Date() }: { now?: Date }) {
  const [step, setStep] = useState<Step>(1);
  const [draft, setDraft] = useState<PeriodDraft>({
    choice: 'last12',
    custom: last12Months(now),
  });
  const [period, setPeriod] = useState<Period>(last12Months(now));
  const [reason, setReason] = useState('');
  const [summary, setSummary] = useState<ComplianceSummary | 'loading' | 'error'>('loading');
  const [generating, setGenerating] = useState(false);
  const [problem, setProblem] = useState<GenerateProblem | null>(null);
  const [result, setResult] = useState<DossierResult | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  // À chaque étape et au résultat, le focus va au titre (pas au premier affichage).
  useEffect(() => {
    if (moved.current) title.current?.focus();
    moved.current = true;
  }, [step]);

  const loadSummary = useCallback((p: Period) => {
    setSummary('loading');
    fetchComplianceSummary(p).then(setSummary, () => {
      setSummary('error');
    });
  }, []);

  const generate = () => {
    if (generating) return;
    setGenerating(true);
    setProblem(null);
    generateDossier(period, reason.trim())
      .then((out) => {
        if (out.ok) {
          setResult(out.value);
          setStep('result');
        } else if (out.unknown) {
          setProblem({ kind: 'unknown' });
        } else {
          setProblem({
            kind: 'failed',
            message: out.message,
            ...(out.requestId ? { requestId: out.requestId } : {}),
          });
        }
      })
      .finally(() => {
        setGenerating(false);
      });
  };

  return (
    <main tabIndex={-1} className="compliance-view">
      <h1>Réglages</h1>
      <SettingsNav current="compliance" />
      <h2>{L.title}</h2>
      <p>{L.intro}</p>
      {step !== 'result' && <Steps steps={[...L.steps]} current={step} />}
      {step === 1 && (
        <PeriodStep
          draft={draft}
          now={now}
          titleRef={title}
          onChange={setDraft}
          onContinue={(p) => {
            setPeriod(p);
            setStep(2);
          }}
        />
      )}
      {step === 2 && (
        <ComplianceReasonStep
          reason={reason}
          titleRef={title}
          onChange={setReason}
          onBack={() => {
            setStep(1);
          }}
          onContinue={() => {
            setProblem(null);
            loadSummary(period);
            setStep(3);
          }}
        />
      )}
      {step === 3 && (
        <CheckStep
          period={period}
          reason={reason.trim()}
          summary={summary}
          generating={generating}
          problem={problem}
          titleRef={title}
          onRetry={() => {
            loadSummary(period);
          }}
          onBack={() => {
            setStep(2);
          }}
          onGenerate={generate}
        />
      )}
      {step === 'result' && result && (
        <ResultView
          result={result}
          titleRef={title}
          onClose={() => {
            setResult(null);
            setReason('');
            setStep(1);
          }}
        />
      )}
    </main>
  );
}
