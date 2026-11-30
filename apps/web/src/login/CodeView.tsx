import type { FormEvent } from 'react';
import { FailureAlert } from '../FailureAlert.js';
import { AUDIT_NOTICE, formatCountdown, lockedMessage } from '../session.js';
import { Alert, Button, FormField, WizardActions } from '../ui/index.js';
import { AuthBlock } from './AuthBlock.js';

/** Libellé du champ de code, à la connexion comme à l'activation. */
export const CODE_LABEL = 'Code à 6 chiffres de votre application d’authentification';

/** Champ du code : chiffres, clavier numérique sur téléphone, remplissage par le système permis. */
export function CodeField({ help }: { help?: string }) {
  return (
    <FormField
      label={CODE_LABEL}
      help={help}
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9 ]*"
      maxLength={7}
      required
    />
  );
}

/**
 * Deuxième étape de la connexion d'un compte à double authentification : le mot de passe est
 * juste, la console demande le code de l'application.
 */
export function CodeView({
  error,
  requestId,
  busy = false,
  lockedSec = 0,
  lockedStartSec,
  announcement = '',
  onSubmit,
  onBack,
}: {
  error?: string;
  requestId?: string;
  busy?: boolean;
  lockedSec?: number;
  lockedStartSec?: number;
  announcement?: string;
  onSubmit?: (form: FormData) => void;
  /** Retour à l'identifiant et au mot de passe. */
  onBack?: () => void;
}) {
  const locked = lockedSec > 0;
  return (
    <AuthBlock>
      <h1>Saisissez votre code</h1>
      {locked && (
        <Alert tone="warning" title="Connexion temporairement bloquée">
          <span className="sr-only">{lockedMessage(lockedStartSec ?? lockedSec)}</span>
          <span aria-hidden="true">
            Nouvel essai possible dans{' '}
            <span className="countdown">{formatCountdown(lockedSec)}</span>.
          </span>
        </Alert>
      )}
      <p className="sr-only" role="status">
        {announcement}
      </p>
      <p>
        Votre mot de passe est correct. Ouvrez l’application d’authentification de votre téléphone
        et saisissez le code affiché pour backup365.
      </p>
      <form
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          onSubmit?.(new FormData(e.currentTarget));
        }}
      >
        <CodeField help="Le code change toutes les 30 secondes." />
        {error && !locked && <FailureAlert problem={{ message: error, requestId }} />}
        <WizardActions
          back={
            <Button variant="secondary" onClick={onBack}>
              Retour
            </Button>
          }
        >
          <Button type="submit" busy={busy} disabled={locked}>
            Valider
          </Button>
        </WizardActions>
      </form>
      <p className="auth-audit">{AUDIT_NOTICE}</p>
    </AuthBlock>
  );
}
