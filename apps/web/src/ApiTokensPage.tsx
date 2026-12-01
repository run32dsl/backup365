import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { requestIdOf } from './apiError.js';
import {
  API_TOKEN_LABELS as L,
  MAX_TOKEN_NAME,
  TOKEN_DAYS,
  createApiToken,
  fetchApiTokens,
  revokeApiToken,
  tokenState,
  type ApiToken,
  type TokenDays,
} from './apiTokens.js';
import { dateTimeOrDash, dayOf, quoted } from './format.js';
import { UNREACHABLE } from './session.js';
import {
  Alert,
  Button,
  ChoiceGroup,
  DataTable,
  Dialog,
  FormField,
  SettingsNav,
  StatusPill,
  WizardActions,
  type Column,
} from './ui/index.js';

/** Réglages, vue « Jetons d'API » (`#/jetons`, administrateurs) : créer, lister, révoquer. */
export function ApiTokensPage() {
  const [tokens, setTokens] = useState<ApiToken[] | 'loading' | 'error'>('loading');
  const [requestId, setRequestId] = useState<string>();
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const load = useCallback(() => {
    fetchApiTokens().then(setTokens, (e: unknown) => {
      setRequestId(requestIdOf(e));
      setTokens('error');
    });
  }, []);
  useEffect(load, [load]);

  return (
    <main tabIndex={-1} className="reports-view tokens-view">
      <h1>Réglages</h1>
      <SettingsNav current="tokens" />
      <h2 className="sr-only">Jetons d’API</h2>
      <p>{L.intro}</p>
      {created ? (
        <CreatedToken
          {...created}
          onDone={() => {
            setCreated(null);
          }}
        />
      ) : (
        <CreateTokenForm
          onCreated={(info, token) => {
            setCreated({ name: info.name, token });
            setTokens((prev) => withToken(prev, info));
            load();
          }}
        />
      )}
      <h2>Jetons existants</h2>
      {tokens === 'error' ? (
        <Alert
          tone="error"
          action={
            <Button
              onClick={() => {
                setTokens('loading');
                load();
              }}
            >
              Réessayer
            </Button>
          }
        >
          Impossible d’afficher les jetons.
          {requestId && <small className="alert-detail">Référence : {requestId}</small>}
        </Alert>
      ) : (
        <TokensTable tokens={tokens} onRevoke={setRevoking} />
      )}
      <RevokeDialog
        token={revoking}
        onClose={() => {
          setRevoking(null);
        }}
        onRevoked={load}
      />
    </main>
  );
}

/** Liste après une création : le jeton créé en tête, sans attendre le rechargement ni doublon. */
export function withToken(list: ApiToken[] | 'loading' | 'error', token: ApiToken): ApiToken[] {
  return [token, ...(Array.isArray(list) ? list.filter((t) => t.id !== token.id) : [])];
}

const DAY_OPTIONS = TOKEN_DAYS.map((d) => ({ value: d, label: `${d} jours` }));

/** Création : un nom et une durée, obligatoires tous deux. */
export function CreateTokenForm({
  onCreated,
}: {
  onCreated: (info: ApiToken, token: string) => void;
}) {
  const [name, setName] = useState('');
  const [days, setDays] = useState<TokenDays>(90);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === '') {
      setError('Donnez un nom au jeton.');
      return;
    }
    setBusy(true);
    createApiToken(name, days)
      .then(
        (out) => {
          if (!out.ok) {
            setError(out.message);
            return;
          }
          setName('');
          onCreated(out.info, out.token);
        },
        () => {
          setError(UNREACHABLE);
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <form className="reports-form" noValidate onSubmit={submit}>
      <FormField
        label={L.name}
        autoComplete="off"
        value={name}
        counterMax={MAX_TOKEN_NAME}
        help={L.nameHelp}
        error={error ?? undefined}
        onChange={(e) => {
          setName(e.currentTarget.value);
          setError(null);
        }}
      />
      <ChoiceGroup
        legend={L.days}
        name="token-days"
        value={days}
        options={DAY_OPTIONS}
        help="Passé ce délai, le jeton est refusé. Il n’existe pas de jeton sans fin."
        onChange={setDays}
      />
      <Alert tone="info">{L.audit}</Alert>
      <WizardActions>
        <Button type="submit" busy={busy}>
          {L.create}
        </Button>
      </WizardActions>
    </form>
  );
}

/** Valeur du jeton, affichée cette seule fois. */
export function CreatedToken({
  name,
  token,
  onDone,
}: {
  name: string;
  token: string;
  onDone: () => void;
}) {
  return (
    <section className="token-created">
      <Alert tone="success" title={L.createdTitle}>
        Jeton {quoted(name)}. {L.createdHelp}
      </Alert>
      {/* Bloc qui passe à la ligne : la valeur entière reste visible à 390 px ; un clic la sélectionne. */}
      <p className="token-label" id="token-value-label">
        {L.value}
      </p>
      <code className="token-value" aria-labelledby="token-value-label">
        {token}
      </code>
      <WizardActions>
        <Button onClick={onDone}>J’ai copié le jeton</Button>
      </WizardActions>
    </section>
  );
}

const STATE_PILLS = {
  active: <StatusPill status="operational" label="Actif" />,
  expired: <StatusPill status="late" label="Expiré" />,
  revoked: <StatusPill status="ended" label="Révoqué" />,
} as const;

export function TokensTable({
  tokens,
  onRevoke,
  now = Date.now(),
}: {
  tokens: ApiToken[] | 'loading';
  onRevoke: (token: ApiToken) => void;
  now?: number;
}) {
  const columns: Column<ApiToken>[] = [
    {
      header: 'Nom',
      rowHeader: true,
      className: 'card-title',
      cell: (t) => (
        <>
          {t.name}
          <span className="cell-secondary">
            Créé le {dayOf(t.createdAt)} par {t.createdBy}
          </span>
        </>
      ),
    },
    { header: 'Expire le', className: 'nowrap', cell: (t) => dayOf(t.expiresAt) },
    { header: 'Dernier usage', className: 'nowrap', cell: (t) => dateTimeOrDash(t.lastUsedAt) },
    { header: 'État', className: 'nowrap', cell: (t) => STATE_PILLS[tokenState(t, now)] },
    {
      header: 'Action',
      className: 'card-action',
      cell: (t) =>
        t.revokedAt === null ? (
          <Button
            variant="danger"
            aria-label={`Révoquer le jeton ${t.name}`}
            onClick={() => {
              onRevoke(t);
            }}
          >
            Révoquer
          </Button>
        ) : null,
    },
  ];
  return (
    <DataTable
      caption="Jetons d’API"
      hideCaption
      columns={columns}
      rows={tokens === 'loading' ? [] : tokens}
      loading={tokens === 'loading'}
      rowKey={(t) => t.id}
      empty={{ message: L.empty }}
    />
  );
}

/** Confirmation de la révocation, définitive. */
function RevokeDialog({
  token,
  onClose,
  onRevoked,
}: {
  token: ApiToken | null;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = () => {
    if (!token) return;
    setBusy(true);
    revokeApiToken(token.id)
      .then(
        (out) => {
          if (!out.ok) {
            setError(out.message);
            return;
          }
          setError(null);
          onRevoked();
          onClose();
        },
        () => {
          setError(UNREACHABLE);
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <Dialog open={token !== null} title={L.revokeTitle} onClose={onClose}>
      <p>
        Jeton {quoted(token?.name ?? '')}. {L.revokeText}
      </p>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="button-row dialog-actions">
        <Button variant="secondary" data-safe onClick={onClose}>
          Annuler
        </Button>
        <Button variant="danger" busy={busy} onClick={confirm}>
          Révoquer
        </Button>
      </div>
    </Dialog>
  );
}
