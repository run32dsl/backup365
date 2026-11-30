import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { requestIdOf } from './apiError.js';
import { UNREACHABLE } from './session.js';
import { Alert, Button, FormField, SettingsNav, WizardActions } from './ui/index.js';
import {
  WEBHOOK_LABELS as L,
  draftError,
  fetchWebhook,
  saveWebhook,
  sendWebhookTest,
  stateSentence,
  type WebhookSettings,
} from './webhook.js';

/** Réglages, vue « Supervision » (`#/supervision`, administrateurs) : adresse, secret, essai. */
export function WebhookPage() {
  const [view, setView] = useState<WebhookSettings | 'loading' | 'error'>('loading');
  const [requestId, setRequestId] = useState<string>();
  const load = useCallback(() => {
    fetchWebhook().then(setView, (e: unknown) => {
      setRequestId(requestIdOf(e));
      setView('error');
    });
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <main tabIndex={-1} className="reports-view">
      <h1>Réglages</h1>
      <SettingsNav current="webhook" />
      <h2 className="sr-only">Supervision</h2>
      {view === 'loading' && <p role="status">Chargement des réglages…</p>}
      {view === 'error' && (
        <Alert
          tone="error"
          action={
            <Button
              onClick={() => {
                setView('loading');
                load();
              }}
            >
              Réessayer
            </Button>
          }
        >
          Impossible d’afficher le réglage de la supervision.
          {requestId && <small className="alert-detail">Référence : {requestId}</small>}
        </Alert>
      )}
      {typeof view === 'object' && <WebhookForm settings={view} onSaved={setView} />}
    </main>
  );
}

/** Formulaire : le secret n'est jamais prérempli, le serveur ne le renvoie pas. */
export function WebhookForm({
  settings,
  onSaved,
}: {
  settings: WebhookSettings;
  onSaved: (settings: WebhookSettings) => void;
}) {
  const [url, setUrl] = useState(settings.url ?? '');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const invalid = draftError(url, secret, settings.secretSet);
    setError(invalid);
    if (invalid) return;
    setBusy('save');
    saveWebhook(url, secret)
      .then(
        (out) => {
          if (!out.ok) {
            setError(out.message);
            return;
          }
          setSecret('');
          onSaved(out.settings);
          setNotice({ ok: true, text: out.settings.url ? L.saved : L.disabled });
        },
        () => {
          setError(UNREACHABLE);
        },
      )
      .finally(() => {
        setBusy(null);
      });
  };
  const test = () => {
    setNotice(null);
    setBusy('test');
    sendWebhookTest()
      .then(setNotice, () => {
        setNotice({ ok: false, text: UNREACHABLE });
      })
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <form className="reports-form" noValidate onSubmit={submit}>
      <p>{L.intro}</p>
      <p>{stateSentence(settings)}</p>
      <FormField
        label={L.url}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={url}
        help={L.urlHelp}
        error={error ?? undefined}
        onChange={(e) => {
          setUrl(e.currentTarget.value);
          setError(null);
        }}
      />
      <FormField
        label={L.secret}
        type="password"
        autoComplete="new-password"
        value={secret}
        maxLength={256}
        help={settings.secretSet ? L.secretKept : L.secretNew}
        onChange={(e) => {
          setSecret(e.currentTarget.value);
          setError(null);
        }}
      />
      <Alert tone="info">
        {L.content} {L.audit} {settings.url ? L.testHelp : L.noTest}
      </Alert>
      <WizardActions
        back={
          <Button
            variant="secondary"
            busy={busy === 'test'}
            disabled={!settings.url}
            title={settings.url ? undefined : L.noTest}
            onClick={test}
          >
            Envoyer un essai
          </Button>
        }
      >
        <Button type="submit" busy={busy === 'save'}>
          Enregistrer
        </Button>
      </WizardActions>
      <div role="status">
        {notice?.ok && (
          <Alert tone="success" role="status">
            {notice.text}
          </Alert>
        )}
      </div>
      {notice && !notice.ok && <Alert tone="error">{notice.text}</Alert>}
    </form>
  );
}
