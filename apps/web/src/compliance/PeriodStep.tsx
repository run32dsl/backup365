import { useState, type FormEvent, type Ref } from 'react';
import {
  COMPLIANCE_LABELS as L,
  last12Months,
  periodOf,
  periodSentence,
  previousYear,
  type Period,
  type PeriodChoice,
} from '../compliance.js';
import { Button, ChoiceGroup, FormField, WIZARD_LABELS, WizardActions } from '../ui/index.js';

export interface PeriodDraft {
  choice: PeriodChoice;
  custom: Period;
}

/** Étape 1 : la période des accès et restaurations (12 derniers mois par défaut). */
export function PeriodStep({
  draft,
  now,
  titleRef,
  onChange,
  onContinue,
}: {
  draft: PeriodDraft;
  now: Date;
  titleRef: Ref<HTMLHeadingElement>;
  onChange: (draft: PeriodDraft) => void;
  onContinue: (period: Period) => void;
}) {
  const [errors, setErrors] = useState<{ from?: string; to?: string }>({});
  const year = previousYear(now).from.slice(0, 4);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const out = periodOf(draft.choice, draft.custom, now);
    if ('errors' in out) {
      setErrors(out.errors);
      const field = out.errors.from ? 'from' : 'to';
      e.currentTarget.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus();
      return;
    }
    setErrors({});
    onContinue(out.period);
  }

  const setCustom = (key: 'from' | 'to', value: string) => {
    setErrors({});
    onChange({ ...draft, custom: { ...draft.custom, [key]: value } });
  };

  return (
    <form className="wizard compliance-period" onSubmit={submit} noValidate>
      <h3 ref={titleRef} tabIndex={-1}>
        {L.steps[0]}
      </h3>
      <ChoiceGroup<PeriodChoice>
        legend={L.periodLegend}
        name="period"
        value={draft.choice}
        options={[
          { value: 'last12', label: '12 derniers mois', hint: periodSentence(last12Months(now)) },
          { value: 'lastYear', label: `Année ${year}` },
          { value: 'custom', label: 'Autres dates' },
        ]}
        help={L.periodHelp}
        onChange={(choice) => {
          setErrors({});
          onChange({ ...draft, choice });
        }}
      />
      {draft.choice === 'custom' && (
        <div className="filters filters-inline">
          <FormField
            label={L.from}
            type="date"
            name="from"
            value={draft.custom.from}
            error={errors.from}
            onChange={(e) => {
              setCustom('from', e.currentTarget.value);
            }}
          />
          <FormField
            label={L.to}
            type="date"
            name="to"
            value={draft.custom.to}
            error={errors.to}
            onChange={(e) => {
              setCustom('to', e.currentTarget.value);
            }}
          />
        </div>
      )}
      <WizardActions>
        <Button type="submit">{WIZARD_LABELS.next}</Button>
      </WizardActions>
    </form>
  );
}
