import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { screenOf } from './App.js';
import { ConsoleView } from './app/ConsoleView.js';
import { CODE_LABEL, CodeView } from './login/CodeView.js';
import { TOTP_ENABLED, TotpView, groupedKey } from './login/TotpPage.js';
import { TOTP_HASH } from './routes.js';
import {
  authenticate,
  enableTotp,
  isCodeStep,
  startTotpSetup,
  verifyLoginCode,
} from './session.js';

const reply = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));

describe('étape de connexion « code »', () => {
  it('asks for the 6-digit code of the authentication app, numeric keyboard, nothing prefilled', () => {
    const html = renderToString(<CodeView />);
    expect(CODE_LABEL).toBe('Code à 6 chiffres de votre application d’authentification');
    expect(html).toContain('Saisissez votre code');
    expect(html).toContain(CODE_LABEL);
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain('Valider');
    expect(html).toContain('Retour');
    expect(html).not.toContain('value=');
    // Sans jargon : ni « TOTP », ni « OTP », ni « 2FA ».
    expect(html).not.toMatch(/TOTP|OTP|2FA/);
  });

  it('shows the lock countdown and hides the error while locked', () => {
    const html = renderToString(<CodeView lockedSec={30} error="Code incorrect." />);
    expect(html).toContain('Connexion temporairement bloquée');
    expect(html).toContain('00:30');
    expect(html).not.toContain('Code incorrect.');
  });

  it('turns the login answer into a code step, then posts the code with the step token', async () => {
    const first = await authenticate('login', 'marie', 'secret secret', () =>
      reply({ totpRequired: true, challenge: 'jeton' }),
    );
    expect(first).toEqual({ ok: true, value: { challenge: 'jeton' } });
    expect(first.ok && isCodeStep(first.value)).toBe(true);

    const fetchFn = vi.fn<typeof fetch>(() =>
      reply({ csrfToken: 't', user: { username: 'marie', role: 'operator', totp: true } }),
    );
    const second = await verifyLoginCode('jeton', '123456', fetchFn);
    expect(second.ok && !isCodeStep(second.value)).toBe(true);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/auth/login/totp');
    expect(init?.body).toBe(JSON.stringify({ challenge: 'jeton', code: '123456' }));
  });

  it('explains a wrong code, and sends an expired step back to the password', async () => {
    const wrong = await verifyLoginCode('j', '000000', () => reply({ error: 'invalid_code' }, 401));
    expect(wrong).toEqual({
      ok: false,
      message:
        'Code incorrect. Saisissez le code affiché en ce moment dans votre application d’authentification.',
    });
    const expired = await verifyLoginCode('j', '000000', () =>
      reply({ error: 'login_expired' }, 401),
    );
    expect(expired).toMatchObject({ ok: false, code: 'login_expired' });
    const locked = await verifyLoginCode('j', '000000', () =>
      reply({ error: 'too_many_attempts', retryAfterSec: 30 }, 429),
    );
    expect(locked).toMatchObject({ ok: false, retryAfterSec: 30 });
  });
});

describe('profil : double authentification', () => {
  it('is reached from the sidebar of a local account, not of a Microsoft account', () => {
    expect(screenOf(TOTP_HASH)).toBe('totp');
    const view = (oidc: boolean) =>
      renderToString(
        <ConsoleView
          user={{ username: 'marie', role: 'operator', ...(oidc ? { oidc } : {}) }}
          entries={[]}
          menuOpen={false}
          onToggleMenu={() => undefined}
          onCloseMenu={() => undefined}
          onLogout={() => undefined}
          totpCurrent
        />,
      );
    expect(view(false)).toContain(
      `<a href="${TOTP_HASH}" aria-current="page"><span class="nav-icon" aria-hidden="true">✓</span><span class="nav-label">Vérification en deux étapes</span></a>`,
    );
    expect(view(true)).not.toContain(TOTP_HASH);
  });

  it('offers the activation while it is off', () => {
    const html = renderToString(<TotpView enabled={false} />);
    expect(html).toContain('<h1>Vérification en deux étapes</h1>');
    expect(html).toContain('Pas encore activée sur votre compte.');
    expect(html).toContain('Activer la vérification en deux étapes');
    expect(html).not.toContain(CODE_LABEL);
  });

  it('shows the key as text, in groups of 4, with the code field and no QR code', () => {
    const html = renderToString(
      <TotpView enabled={false} secret="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" />,
    );
    expect(groupedKey('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
    expect(html).toContain('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567');
    expect(html).toContain(CODE_LABEL);
    // Le mot de passe actuel est exigé : une session volée ne suffit pas à activer.
    expect(html).toContain('Mot de passe actuel');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('Annuler');
    const text = html.replace('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567', '');
    expect(text).not.toMatch(/<img|<canvas|<svg|QR/);
    expect(text).not.toMatch(/TOTP|OTP|2FA/);
  });

  it('confirms the activation, then shows it as active', () => {
    const saved = renderToString(<TotpView enabled saved />);
    expect(saved).toContain(TOTP_ENABLED);
    expect(saved).not.toContain('Activer la vérification en deux étapes');
    expect(renderToString(<TotpView enabled />)).toContain('Activée sur votre compte.');
  });

  it('calls the setup and enable routes, and explains a wrong code', async () => {
    const setup = vi.fn<typeof fetch>(() => reply({ secret: 'ABCD' }));
    expect(await startTotpSetup(setup)).toEqual({ ok: true, value: 'ABCD' });
    expect(setup.mock.calls[0]?.[0]).toBe('/api/auth/totp/setup');

    const enable = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    expect(await enableTotp('mot de passe', '123456', enable)).toEqual({ ok: true, value: null });
    expect(enable.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ currentPassword: 'mot de passe', code: '123456' }),
    );

    const wrong = await enableTotp('m', '000000', () => reply({ error: 'invalid_code' }, 400));
    expect(wrong).toMatchObject({ ok: false, message: expect.stringContaining('Code incorrect') });
    const badPassword = await enableTotp('m', '0', () => reply({ error: 'wrong_password' }, 403));
    expect(badPassword).toMatchObject({ message: 'Le mot de passe actuel est incorrect.' });
  });
});
