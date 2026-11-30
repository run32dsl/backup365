import { useEffect, useState, type FormEvent } from 'react';
import type { Problem } from '../apiError.js';
import { FailureAlert } from '../FailureAlert.js';
import { fetchMailboxes } from '../plans/api.js';
import type { Mailbox } from '../plans/model.js';
import { REASON, REASON_EXAMPLES, ReasonField } from '../RestoreJourney.js';
import { Address, Button, ChoiceGroup, Dialog, ResultList } from '../ui/index.js';

/** Compte dont on règle les boîtes autorisées (issue #648). */
export interface ScopeTarget {
  id: number;
  username: string;
  /** Liste actuelle ; `null` = toutes les boîtes. */
  scope: string[] | null;
}

export const SCOPE_TEXTS = {
  title: 'Boîtes autorisées',
  legend: 'Boîtes mail que ce compte peut consulter',
  all: 'Toutes les boîtes',
  some: 'Seulement les boîtes cochées',
  list: 'Boîtes cochées',
  help: 'Hors de cette liste, ce compte ne voit aucun mail : ni recherche, ni lecture, ni export. Chaque tentative est inscrite au journal d’audit.',
  noneChecked: 'Cochez au moins une boîte.',
  loading: 'Chargement des boîtes…',
  empty: 'Aucune boîte sauvegardée pour l’instant.',
} as const;

/** Phrase de succès du bandeau. */
export const scopeDone = (username: string, scope: string[] | null): string =>
  scope === null
    ? `${username} peut consulter toutes les boîtes.`
    : `${username} peut consulter ${scope.length === 1 ? '1 boîte' : `${scope.length} boîtes`}.`;

/** Formulaire sans appel réseau : la liste des boîtes est passée en propriété. */
export function MailboxScopeForm({
  target,
  mailboxes,
  error,
  failure,
  busy = false,
  onSubmit,
  onCancel,
}: {
  target: ScopeTarget;
  /** Boîtes sauvegardées ; `null` pendant le chargement. */
  mailboxes: Mailbox[] | null;
  error?: { reason?: string; list?: string } | undefined;
  failure?: Problem | undefined;
  busy?: boolean;
  onSubmit?: (scope: string[] | null, reason: string) => void;
  onCancel?: () => void;
}) {
  const [mode, setMode] = useState<'all' | 'some'>(target.scope === null ? 'all' : 'some');
  const [checked, setChecked] = useState<string[]>(target.scope ?? []);
  const [reason, setReason] = useState('');
  // Une boîte de la liste qui n'est plus au catalogue reste affichée : on ne la retire pas en silence.
  const known = new Set((mailboxes ?? []).map((m) => m.id));
  const rows: Mailbox[] = [
    ...(mailboxes ?? []),
    ...(target.scope ?? []).filter((id) => !known.has(id)).map((id) => ({ id, displayName: '' })),
  ];
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        onSubmit?.(
          mode === 'all' ? null : rows.map((m) => m.id).filter((id) => checked.includes(id)),
          reason.trim(),
        );
      }}
    >
      <ResultList rows={[['Compte', target.username]]} />
      <ChoiceGroup
        legend={SCOPE_TEXTS.legend}
        name="mailbox-scope"
        value={mode}
        options={[
          { value: 'all', label: SCOPE_TEXTS.all },
          { value: 'some', label: SCOPE_TEXTS.some },
        ]}
        help={SCOPE_TEXTS.help}
        onChange={setMode}
      />
      {mode === 'some' && (
        <fieldset
          className="choices"
          aria-describedby={error?.list ? 'mailbox-scope-error' : undefined}
        >
          <legend>{SCOPE_TEXTS.list}</legend>
          {mailboxes === null ? (
            <p role="status">{SCOPE_TEXTS.loading}</p>
          ) : rows.length === 0 ? (
            <p>{SCOPE_TEXTS.empty}</p>
          ) : (
            <div className="choice-list">
              {rows.map((m) => (
                <label key={m.id} className="choice">
                  <input
                    type="checkbox"
                    aria-invalid={error?.list ? true : undefined}
                    checked={checked.includes(m.id)}
                    onChange={() => {
                      setChecked((c) =>
                        c.includes(m.id) ? c.filter((id) => id !== m.id) : [...c, m.id],
                      );
                    }}
                  />
                  <span>
                    {m.displayName && m.displayName !== m.id ? `${m.displayName} · ` : ''}
                    <Address value={m.id} />
                  </span>
                </label>
              ))}
            </div>
          )}
          {error?.list && (
            <p id="mailbox-scope-error" className="field-error" role="alert">
              {error.list}
            </p>
          )}
        </fieldset>
      )}
      <ReasonField
        of="de la modification"
        placeholder={REASON_EXAMPLES.mailboxScope}
        value={reason}
        error={error?.reason}
        onChange={setReason}
      />
      {failure && <FailureAlert problem={failure} />}
      <div className="button-row dialog-actions">
        <Button variant="secondary" data-safe onClick={onCancel}>
          Annuler
        </Button>
        <Button type="submit" busy={busy}>
          Enregistrer
        </Button>
      </div>
    </form>
  );
}

/** Boîte « Boîtes autorisées » : rien n'est envoyé avant la validation. */
export function MailboxScopeDialog({
  target,
  run,
  onClose,
}: {
  target: ScopeTarget | null;
  run: (scope: string[] | null, reason: string) => Promise<true | Problem>;
  onClose: () => void;
}) {
  const [mailboxes, setMailboxes] = useState<Mailbox[] | null>(null);
  const [error, setError] = useState<{ reason?: string; list?: string }>();
  const [failure, setFailure] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setError(undefined);
    setFailure(undefined);
    setBusy(false);
    if (!target) return;
    let live = true;
    setMailboxes(null);
    void fetchMailboxes().then((r) => {
      if (live) setMailboxes(r.mailboxes);
    });
    return () => {
      live = false;
    };
  }, [target]);
  return (
    <Dialog open={target !== null} title={SCOPE_TEXTS.title} onClose={onClose}>
      {target && (
        <MailboxScopeForm
          key={target.id}
          target={target}
          mailboxes={mailboxes}
          error={error}
          failure={failure}
          busy={busy}
          onCancel={onClose}
          onSubmit={(scope, reason) => {
            if (busy) return;
            const next = {
              ...(reason ? {} : { reason: REASON.error }),
              ...(scope !== null && scope.length === 0 ? { list: SCOPE_TEXTS.noneChecked } : {}),
            };
            if (next.reason || next.list) {
              setError(next);
              return;
            }
            setError(undefined);
            setFailure(undefined);
            setBusy(true);
            void run(scope, reason).then((result) => {
              setBusy(false);
              if (result === true) onClose();
              else setFailure(result);
            });
          }}
        />
      )}
    </Dialog>
  );
}
