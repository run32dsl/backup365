import { useState, type FormEvent, type Ref } from 'react';
import { COMPLIANCE_LABELS as L, reasonError } from '../compliance.js';
import { MAX_REASON_LENGTH } from '../mail.js';
import { Button, FormField, WIZARD_LABELS, WizardActions } from '../ui/index.js';

/** Étape 2 : le motif, obligatoire. Aucun élément sauvegardé n'est ouvert : pas de bandeau. */
export function ComplianceReasonStep({
  reason,
  titleRef,
  onChange,
  onBack,
  onContinue,
}: {
  reason: string;
  titleRef: Ref<HTMLHeadingElement>;
  onChange: (reason: string) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const [error, setError] = useState<string | undefined>();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const problem = reasonError(reason);
    setError(problem);
    if (problem) e.currentTarget.querySelector<HTMLInputElement>('input[name="reason"]')?.focus();
    else onContinue();
  }

  return (
    <form className="wizard" onSubmit={submit} noValidate>
      <h3 ref={titleRef} tabIndex={-1}>
        {L.reasonTitle}
      </h3>
      <FormField
        label={L.reason}
        type="text"
        name="reason"
        required
        counterMax={MAX_REASON_LENGTH}
        placeholder={L.reasonExample}
        help={L.reasonHelp}
        error={error}
        value={reason}
        onChange={(e) => {
          setError(undefined);
          onChange(e.currentTarget.value);
        }}
      />
      <WizardActions
        back={
          <Button variant="secondary" data-safe onClick={onBack}>
            {WIZARD_LABELS.back}
          </Button>
        }
      >
        <Button type="submit">{WIZARD_LABELS.next}</Button>
      </WizardActions>
    </form>
  );
}
