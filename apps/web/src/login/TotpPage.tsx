import { useState, type FormEvent } from 'react';
import { FailureAlert } from '../FailureAlert.js';
import { UNREACHABLE, enableTotp, startTotpSetup, type Outcome } from '../session.js';
import { Alert, Button, WizardActions } from '../ui/index.js';
import { AuthBlock } from './AuthBlock.js';
import { CodeField } from './CodeView.js';
import { Field, text } from './Field.js';

export const TOTP_ENABLED = 'Vérification en deux étapes activée.';

/** Clé lisible : groupes de 4 caractères, comme les applications l'affichent. */
export const groupedKey = (key: string): string => key.replace(/(.{4})(?=.)/g, '$1 ');

type Failure = { message: string; requestId?: string };

/** Vue sans état : désactivée, activation en cours (clé et code), ou activée. */
export function TotpView({
  enabled,
  secret,
  saved = false,
  error,
  busy = false,
  onStart,
  onSubmit,
  onCancel,
}: {
  enabled: boolean;
  /** Clé à saisir dans l'application : présente pendant l'activation. */
  secret?: string;
  /** L'activation vient de réussir : confirmation sous le titre. */
  saved?: boolean;
  error?: Failure;
  busy?: boolean;
  onStart?: () => void;
  onSubmit?: (form: FormData) => void;
  onCancel?: () => void;
}) {
  return (
    <AuthBlock plain>
      <h1>Vérification en deux étapes</h1>
      <p>
        En plus du mot de passe, la console demande à chaque connexion un code à 6 chiffres. Ce code
        est affiché par une application d’authentification installée sur votre téléphone.
      </p>
      {saved && (
        <Alert tone="success" title={TOTP_ENABLED}>
          À votre prochaine connexion, la console vous demandera le code de votre application.
        </Alert>
      )}
      {enabled && !saved && <p className="totp-state">Activée sur votre compte.</p>}
      {!enabled && !secret && (
        <>
          <p className="totp-state">Pas encore activée sur votre compte.</p>
          {error && <FailureAlert problem={error} />}
          <Button busy={busy} onClick={onStart}>
            Activer la vérification en deux étapes
          </Button>
        </>
      )}
      {!enabled && secret && (
        <form
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            onSubmit?.(new FormData(e.currentTarget));
          }}
        >
          <ol className="totp-steps">
            <li>
              Dans votre application d’authentification, ajoutez un compte en choisissant la saisie
              manuelle d’une clé, puis recopiez cette clé :
              <code className="totp-key">{groupedKey(secret)}</code>
              Conservez-la en lieu sûr : elle permet d’ajouter la console sur un autre téléphone.
            </li>
            <li>
              Pour confirmer, saisissez ci-dessous votre mot de passe et le code que l’application
              affiche.
            </li>
          </ol>
          <Field
            label="Mot de passe actuel"
            name="current"
            type="password"
            autoComplete="current-password"
          />
          <CodeField help="L’activation n’est enregistrée qu’avec un code juste." />
          {error && <FailureAlert problem={error} />}
          <WizardActions
            back={
              <Button variant="secondary" onClick={onCancel}>
                Annuler
              </Button>
            }
          >
            <Button type="submit" busy={busy}>
              Activer
            </Button>
          </WizardActions>
        </form>
      )}
    </AuthBlock>
  );
}

/** Écran du profil : activation volontaire, confirmée par un premier code juste. */
export function TotpPage({ enabled, onEnabled }: { enabled: boolean; onEnabled?: () => void }) {
  const [secret, setSecret] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const run = <T,>(request: Promise<Outcome<T>>, done: (value: T) => void) => {
    setBusy(true);
    setError(undefined);
    request.then(
      (outcome) => {
        setBusy(false);
        if (outcome.ok) done(outcome.value);
        else setError(outcome);
      },
      () => {
        setBusy(false);
        setError({ message: UNREACHABLE });
      },
    );
  };
  return (
    <TotpView
      enabled={enabled || saved}
      secret={secret}
      saved={saved}
      error={error}
      busy={busy}
      onStart={() => {
        run(startTotpSetup(), setSecret);
      }}
      onSubmit={(form) => {
        run(enableTotp(text(form, 'current'), text(form, 'code').replace(/\s/g, '')), () => {
          setSecret(undefined);
          setSaved(true);
          onEnabled?.();
        });
      }}
      onCancel={() => {
        setSecret(undefined);
        setError(undefined);
      }}
    />
  );
}
