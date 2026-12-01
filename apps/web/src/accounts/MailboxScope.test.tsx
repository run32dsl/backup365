import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountsView } from '../AccountsPage.js';
import { scopeSummary, updateMailboxScope, type AccountInfo } from '../accounts.js';
import { detailLabel, reasonLabel, targetView } from '../auditLabels.js';
import { MailboxScopeForm, scopeDone } from './MailboxScope.js';

const account = (over: Partial<AccountInfo>): AccountInfo => ({
  id: 2,
  username: 'operateur-limite',
  role: 'operator',
  disabled: false,
  mustChangePassword: false,
  createdAt: '',
  ...over,
});

const MAILBOXES = [
  { id: 'claire@exemple.fr', displayName: 'Claire' },
  { id: 'marc@exemple.fr', displayName: 'Marc' },
];

describe('boîtes autorisées dans le tableau des comptes', () => {
  it('summarises the list under the role and offers the button on operators only', () => {
    const html = renderToString(
      <AccountsView
        state={[
          account({ id: 1, username: 'root', role: 'admin' }),
          account({ mailboxScope: ['claire@exemple.fr', 'marc@exemple.fr'] }),
          account({ id: 3, username: 'libre' }),
        ]}
      />,
    );
    expect(html).toContain('2 boîtes autorisées');
    expect(html).toContain('Toutes les boîtes');
    expect(html.match(/aria-label="Boîtes autorisées : /g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="Boîtes autorisées : root"');
  });

  it('lays the actions on the row grid, « Désactiver » last (#681)', () => {
    const html = renderToString(
      <AccountsView
        state={[
          account({ id: 1, username: 'root', role: 'admin' }),
          account({ id: 3, username: 'libre' }),
        ]}
      />,
    );
    const cells = html.match(/<div class="button-row row-actions acct-actions">.*?<\/div>/gs) ?? [];
    expect(cells).toHaveLength(2);
    for (const cell of cells) {
      const buttons = cell.match(/<button[^>]*>/g) ?? [];
      expect(buttons.at(-1)).toContain('aria-label="Désactiver : ');
      expect(buttons.at(-1)).toContain('class="btn btn-danger action-half"');
      expect(buttons.at(-2)).toContain('aria-label="Modifier le rôle : ');
      expect(buttons.at(-2)).toContain('class="btn btn-secondary action-half"');
    }
    // Opérateur : « Réinitialiser » et « Boîtes autorisées » côte à côte ; administrateur : seul.
    expect(cells[0]).not.toContain('action-pair');
    expect(cells[1]?.match(/action-pair/g)).toHaveLength(2);
  });

  it('keeps « Réactiver » last for a disabled account (#681)', () => {
    const html = renderToString(
      <AccountsView state={[account({ id: 4, username: 'ancien', disabled: true })]} />,
    );
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.at(-1)).toContain('aria-label="Réactiver : ancien"');
    expect(buttons.at(-1)).toContain('action-half');
  });

  it('words each case simply', () => {
    expect(scopeSummary(account({ role: 'admin' }))).toBeNull();
    expect(scopeSummary(account({ mailboxScope: null }))).toBe('Toutes les boîtes');
    expect(scopeSummary(account({ mailboxScope: [] }))).toBe('Aucune boîte');
    expect(scopeSummary(account({ mailboxScope: ['a'] }))).toBe('1 boîte autorisée');
    expect(scopeDone('bob', null)).toBe('bob peut consulter toutes les boîtes.');
    expect(scopeDone('bob', ['a', 'b'])).toBe('bob peut consulter 2 boîtes.');
  });
});

describe('MailboxScopeForm', () => {
  it('ticks the current list, keeps an unknown mailbox visible, and asks for a reason', () => {
    const html = renderToString(
      <MailboxScopeForm
        target={{ id: 2, username: 'operateur-limite', scope: ['marc@exemple.fr', 'ancienne'] }}
        mailboxes={MAILBOXES}
      />,
    );
    expect(html).toMatch(/checked="" value="some"/);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html.match(/type="checkbox" checked=""/g)).toHaveLength(2);
    expect(html).toContain('ancienne');
    expect(html).toContain('Motif de la modification (obligatoire)');
  });

  it('hides the list when every mailbox is allowed', () => {
    const html = renderToString(
      <MailboxScopeForm target={{ id: 2, username: 'x', scope: null }} mailboxes={MAILBOXES} />,
    );
    expect(html).toMatch(/checked="" value="all"/);
    expect(html).not.toContain('type="checkbox"');
  });
});

describe('API et journal', () => {
  it('sends the list and the reason with PUT', async () => {
    const fetchFn = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
    await updateMailboxScope(2, ['a'], 'Ticket', fetchFn as unknown as typeof fetch);
    expect(fetchFn).toHaveBeenCalledWith('/api/accounts/2/mailboxes', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mailboxes: ['a'], reason: 'Ticket' }),
    });
  });

  it('shows the list as a system detail and the typed text as the reason', () => {
    expect(detailLabel('mailbox_scope:a@x|b@x;reason=Ticket 1')).toBe(
      'Boîtes autorisées : a@x, b@x',
    );
    expect(reasonLabel('mailbox_scope:a@x|b@x;reason=Ticket 1')).toBe('Ticket 1');
    expect(detailLabel('mailbox_scope:*;reason=Fin')).toBe('Boîtes autorisées : toutes');
    expect(detailLabel('out_of_scope')).toBe('Boîte hors des boîtes autorisées');
    expect(reasonLabel('out_of_scope')).toBe('');
    expect(targetView({ resource: 'mail.search', target: '*scope' }, null).secondary).toBe(
      'ses boîtes autorisées',
    );
  });
});
