import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { AuthService, MAX_FAILURES } from './auth.js';
import { CSRF_HEADER, SESSION_COOKIE } from './auth-hook.js';
import { SqliteAccountStore } from './sqlite/sqlite-account-store.js';
import { SqliteAuditLog } from './sqlite/sqlite-audit-log.js';
import { CHEAP_SCRYPT, TEST_PASSWORD, addAccount } from './test-support.js';
import { base32Decode, base32Encode, deriveTotpKey, totp } from './totp.js';

const T0 = Date.UTC(2026, 10, 30, 9, 0, 0);

function setup(options: { totpKey?: boolean } = {}) {
  let now = T0;
  const store = SqliteAccountStore.open(':memory:');
  const auth = new AuthService({
    store,
    now: () => now,
    hashParams: CHEAP_SCRYPT,
    ...(options.totpKey === false ? {} : { totpKey: deriveTotpKey('phrase de test') }),
  });
  const audit = SqliteAuditLog.open(':memory:');
  const app = buildApp({ version: '1', auth, audit });
  return {
    store,
    auth,
    audit,
    app,
    /** Avance l'horloge du service (temporisation, pas de temps du code). */
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

type Ctx = ReturnType<typeof setup>;

const post = (app: FastifyInstance, url: string, payload: unknown, headers = {}) =>
  app.inject({ method: 'POST', url, payload: payload as object, headers });

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = String(res.headers['set-cookie']);
  return raw.slice(0, raw.indexOf(';'));
}

async function login(ctx: Ctx, username: string) {
  return post(ctx.app, '/api/auth/login', { username, password: TEST_PASSWORD });
}

/** Connecte `username` (sans double authentification) et renvoie les en-têtes de sa session. */
async function signIn(ctx: Ctx, username: string) {
  const res = await login(ctx, username);
  const { csrfToken } = res.json() as { csrfToken: string };
  return { cookie: cookieOf(res), [CSRF_HEADER]: csrfToken };
}

/** Connexion complète d'un compte à double authentification (mot de passe, puis code). */
async function signInWithCode(ctx: Ctx, username: string, secret: Buffer) {
  const { challenge } = (await login(ctx, username)).json() as { challenge: string };
  const res = await post(ctx.app, '/api/auth/login/totp', {
    challenge,
    code: totp(secret, ctx.now()),
  });
  expect(res.statusCode).toBe(200);
  const { csrfToken } = res.json() as { csrfToken: string };
  return { cookie: cookieOf(res), [CSRF_HEADER]: csrfToken };
}

/** Active la double authentification de `username` et renvoie son secret. */
async function enable(ctx: Ctx, username: string): Promise<Buffer> {
  const headers = await signIn(ctx, username);
  const setupRes = await post(ctx.app, '/api/auth/totp/setup', {}, headers);
  const secret = base32Decode((setupRes.json() as { secret: string }).secret)!;
  const res = await post(
    ctx.app,
    '/api/auth/totp/enable',
    { currentPassword: TEST_PASSWORD, code: totp(secret, ctx.now()) },
    headers,
  );
  expect(res.statusCode).toBe(204);
  // Pas suivant : le code de l'activation ne resservira pas.
  ctx.advance(30_000);
  return secret;
}

async function actions(audit: SqliteAuditLog) {
  return (await audit.list({ limit: 100, offset: 0 })).items
    .reverse()
    .map((e) => `${e.action}:${e.reason ?? ''}`);
}

describe('activation depuis le profil', () => {
  it('shows the key as text, and records nothing until a first valid code', async () => {
    const ctx = setup();
    const account = await addAccount(ctx.auth, 'marie');
    const headers = await signIn(ctx, 'marie');
    const res = await post(ctx.app, '/api/auth/totp/setup', {}, headers);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { secret } = res.json() as { secret: string };
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    // Clé affichée, rien d'enregistré.
    expect(ctx.store.findById(account.id)?.totpSecret).toBeNull();
    const me = await ctx.app.inject({ url: '/api/auth/me', headers });
    expect((me.json() as { user: object }).user).toEqual({ username: 'marie', role: 'operator' });

    // Une autre session du même compte (autre navigateur) : fermée par l'activation.
    const other = await signIn(ctx, 'marie');
    const code = totp(base32Decode(secret)!, ctx.now());
    const ok = await post(
      ctx.app,
      '/api/auth/totp/enable',
      { currentPassword: TEST_PASSWORD, code },
      headers,
    );
    expect(ok.statusCode).toBe(204);
    expect((await ctx.app.inject({ url: '/api/auth/me', headers: other })).statusCode).toBe(401);
    expect(ctx.store.findById(account.id)?.totpSecret).not.toBeNull();
    const after = await ctx.app.inject({ url: '/api/auth/me', headers });
    expect((after.json() as { user: { totp?: boolean } }).user.totp).toBe(true);
    expect(await actions(ctx.audit)).toContain('account.update:totp_enabled');
  });

  it('refuses a wrong code and stays disabled', async () => {
    const ctx = setup();
    const account = await addAccount(ctx.auth, 'marie');
    const headers = await signIn(ctx, 'marie');
    const { secret } = (await post(ctx.app, '/api/auth/totp/setup', {}, headers)).json() as {
      secret: string;
    };
    const right = totp(base32Decode(secret)!, ctx.now());
    const wrong = right === '000000' ? '111111' : '000000';
    const res = await post(
      ctx.app,
      '/api/auth/totp/enable',
      { currentPassword: TEST_PASSWORD, code: wrong },
      headers,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_code' });
    expect(ctx.store.findById(account.id)?.totpSecret).toBeNull();
    expect(await actions(ctx.audit)).toContain('auth.login_failed:totp_enable_failed');
  });

  it('refuses a wrong current password, even with the right code (stolen session)', async () => {
    const ctx = setup();
    const account = await addAccount(ctx.auth, 'marie');
    const headers = await signIn(ctx, 'marie');
    const { secret } = (await post(ctx.app, '/api/auth/totp/setup', {}, headers)).json() as {
      secret: string;
    };
    const res = await post(
      ctx.app,
      '/api/auth/totp/enable',
      { currentPassword: 'pas le bon mot de passe', code: totp(base32Decode(secret)!, ctx.now()) },
      headers,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'wrong_password' });
    expect(ctx.store.findById(account.id)?.totpSecret).toBeNull();
  });

  it('refuses a code before any key was shown, after 15 minutes, a second activation, and without the key', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const headers = await signIn(ctx, 'marie');
    const body = { currentPassword: TEST_PASSWORD, code: '123456' };
    const early = await post(ctx.app, '/api/auth/totp/enable', body, headers);
    expect(early.json()).toEqual({ error: 'totp_setup_expired' });
    const { secret } = (await post(ctx.app, '/api/auth/totp/setup', {}, headers)).json() as {
      secret: string;
    };
    ctx.advance(15 * 60_000);
    const late = await post(
      ctx.app,
      '/api/auth/totp/enable',
      { currentPassword: TEST_PASSWORD, code: totp(base32Decode(secret)!, ctx.now()) },
      headers,
    );
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: 'totp_setup_expired' });

    const marie = await enable(ctx, 'marie');
    const again = await post(
      ctx.app,
      '/api/auth/totp/setup',
      {},
      await signInWithCode(ctx, 'marie', marie),
    );
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'totp_already_enabled' });

    const noKey = setup({ totpKey: false });
    await addAccount(noKey.auth, 'paul');
    const paul = await signIn(noKey, 'paul');
    const res = await post(noKey.app, '/api/auth/totp/setup', {}, paul);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'totp_unavailable' });
    const enableRes = await post(noKey.app, '/api/auth/totp/enable', body, paul);
    expect(enableRes.statusCode).toBe(503);
  });

  it('refuses a Microsoft account: its second factor belongs to Entra ID', async () => {
    const ctx = setup();
    const account = ctx.store.createOidc({
      username: 'm@exemple.fr',
      role: 'operator',
      subject: 's',
    });
    const { token, csrfToken } = ctx.auth.startSession(account);
    const res = await post(
      ctx.app,
      '/api/auth/totp/setup',
      {},
      { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: csrfToken },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'oidc_account' });
  });

  it('requires a session and the CSRF token', async () => {
    const ctx = setup();
    expect((await post(ctx.app, '/api/auth/totp/setup', {})).statusCode).toBe(401);
    expect((await post(ctx.app, '/api/auth/totp/enable', {})).statusCode).toBe(401);
    await addAccount(ctx.auth, 'marie');
    const { cookie } = await signIn(ctx, 'marie');
    expect((await post(ctx.app, '/api/auth/totp/setup', {}, { cookie })).statusCode).toBe(403);
    const body = { currentPassword: TEST_PASSWORD, code: '123456' };
    expect((await post(ctx.app, '/api/auth/totp/enable', body, { cookie })).statusCode).toBe(403);
  });
});

describe('connexion avec code', () => {
  it('without activation, the login opens the session as before', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const res = await login(ctx, 'marie');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      csrfToken: expect.any(String) as string,
      user: { username: 'marie', role: 'operator' },
    });
    expect(String(res.headers['set-cookie'])).toContain(`${SESSION_COOKIE}=`);
  });

  it('asks for the code after the password, and opens the session only with the right one', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const first = await login(ctx, 'marie');
    expect(first.statusCode).toBe(200);
    expect(first.headers['set-cookie']).toBeUndefined();
    const { totpRequired, challenge } = first.json() as {
      totpRequired: boolean;
      challenge: string;
    };
    expect(totpRequired).toBe(true);

    const right = totp(secret, ctx.now());
    const wrong = right === '000000' ? '111111' : '000000';
    const refused = await post(ctx.app, '/api/auth/login/totp', { challenge, code: wrong });
    expect(refused.statusCode).toBe(401);
    expect(refused.json()).toEqual({ error: 'invalid_code' });
    expect(refused.headers['set-cookie']).toBeUndefined();

    // Espaces tolérés (« 123 456 »).
    const code = `${right.slice(0, 3)} ${right.slice(3)}`;
    const ok = await post(ctx.app, '/api/auth/login/totp', { challenge, code });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { user: object }).user).toEqual({
      username: 'marie',
      role: 'operator',
      totp: true,
    });
    const me = await ctx.app.inject({ url: '/api/auth/me', headers: { cookie: cookieOf(ok) } });
    expect(me.statusCode).toBe(200);
    expect(await actions(ctx.audit)).toEqual(
      expect.arrayContaining(['auth.login_failed:bad_code', 'auth.login:']),
    );
  });

  it('refuses a code already used, an unknown step, and a step older than 5 minutes', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const { challenge } = (await login(ctx, 'marie')).json() as { challenge: string };
    const code = totp(secret, ctx.now());
    expect((await post(ctx.app, '/api/auth/login/totp', { challenge, code })).statusCode).toBe(200);
    // Même code, nouvelle étape : refusé (un code ne sert qu'une fois).
    const again = (await login(ctx, 'marie')).json() as { challenge: string };
    const replay = await post(ctx.app, '/api/auth/login/totp', {
      challenge: again.challenge,
      code,
    });
    expect(replay.json()).toEqual({ error: 'invalid_code' });

    const forged = await post(ctx.app, '/api/auth/login/totp', { challenge: 'x', code });
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toEqual({ error: 'login_expired' });

    const late = (await login(ctx, 'marie')).json() as { challenge: string };
    ctx.advance(5 * 60_000);
    const res = await post(ctx.app, '/api/auth/login/totp', {
      challenge: late.challenge,
      code: totp(secret, ctx.now()),
    });
    expect(res.json()).toEqual({ error: 'login_expired' });
  });

  it('closes a pending code step when the account is disabled or its password reset', async () => {
    const ctx = setup();
    const account = await addAccount(ctx.auth, 'marie');
    await addAccount(ctx.auth, 'admin', 'admin');
    const secret = await enable(ctx, 'marie');
    const first = (await login(ctx, 'marie')).json() as { challenge: string };
    ctx.store.update(account.id, { disabled: true });
    const disabled = await post(ctx.app, '/api/auth/login/totp', {
      challenge: first.challenge,
      code: totp(secret, ctx.now()),
    });
    expect(disabled.json()).toEqual({ error: 'login_expired' });

    ctx.store.update(account.id, { disabled: false });
    const second = (await login(ctx, 'marie')).json() as { challenge: string };
    await ctx.auth.resetPassword(account.id, 'un nouveau mot de passe');
    const reset = await post(ctx.app, '/api/auth/login/totp', {
      challenge: second.challenge,
      code: totp(secret, ctx.now()),
    });
    expect(reset.json()).toEqual({ error: 'login_expired' });
  });

  it('counts code failures per IP address too, whatever the account', async () => {
    const ctx = setup();
    const secrets = new Map<string, Buffer>();
    for (const name of ['a1', 'a2', 'a3']) {
      await addAccount(ctx.auth, name);
      secrets.set(name, await enable(ctx, name));
    }
    // Cinq codes faux depuis la même adresse, répartis sur trois comptes.
    for (const name of ['a1', 'a1', 'a2', 'a2', 'a3']) {
      const { challenge } = (await login(ctx, name)).json() as { challenge: string };
      const right = totp(secrets.get(name)!, ctx.now());
      await post(ctx.app, '/api/auth/login/totp', {
        challenge,
        code: right === '000000' ? '111111' : '000000',
      });
    }
    expect((await login(ctx, 'a3')).statusCode).toBe(429);
  });

  it('limits code attempts like password attempts: 429 after five failures', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const { challenge } = (await login(ctx, 'marie')).json() as { challenge: string };
    const right = totp(secret, ctx.now());
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_FAILURES; i += 1) {
      const res = await post(ctx.app, '/api/auth/login/totp', { challenge, code: wrong });
      expect(res.statusCode, `essai ${i + 1}`).toBe(401);
    }
    const locked = await post(ctx.app, '/api/auth/login/totp', { challenge, code: right });
    expect(locked.statusCode).toBe(429);
    expect(locked.headers['retry-after']).toBe('30');
    // Le mot de passe du même compte est bloqué aussi : un seul compteur.
    expect((await login(ctx, 'marie')).statusCode).toBe(429);
    expect((await actions(ctx.audit)).filter((a) => a === 'auth.login_failed:locked')).toHaveLength(
      1,
    );
  });

  it('a right password does not reset the code failures of the account', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const wrong = totp(secret, ctx.now()) === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_FAILURES - 1; i += 1) {
      const { challenge } = (await login(ctx, 'marie')).json() as { challenge: string };
      await post(ctx.app, '/api/auth/login/totp', { challenge, code: wrong });
    }
    const { challenge } = (await login(ctx, 'marie')).json() as { challenge: string };
    await post(ctx.app, '/api/auth/login/totp', { challenge, code: wrong });
    expect((await login(ctx, 'marie')).statusCode).toBe(429);
  });

  it('limits activation attempts with the same throttle', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const headers = await signIn(ctx, 'marie');
    const { secret } = (await post(ctx.app, '/api/auth/totp/setup', {}, headers)).json() as {
      secret: string;
    };
    const right = totp(base32Decode(secret)!, ctx.now());
    const wrong = right === '000000' ? '111111' : '000000';
    const body = (code: string) => ({ currentPassword: TEST_PASSWORD, code });
    for (let i = 0; i < MAX_FAILURES; i += 1) {
      await post(ctx.app, '/api/auth/totp/enable', body(wrong), headers);
    }
    const res = await post(ctx.app, '/api/auth/totp/enable', body(right), headers);
    expect(res.statusCode).toBe(429);
  });

  it('stores the secret encrypted: the database value is not the secret', async () => {
    const ctx = setup();
    const account = await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const stored = ctx.store.findById(account.id)!.totpSecret!;
    expect(stored).not.toContain(base32Encode(secret));
    expect(stored).not.toContain(secret.toString('hex'));
    expect(stored).not.toContain(secret.toString('base64url'));
    expect(stored).not.toContain(secret.toString('base64'));
    expect(stored.startsWith('v1$')).toBe(true);
  });

  it('fails closed when the key is gone: no session, 503', async () => {
    const ctx = setup();
    await addAccount(ctx.auth, 'marie');
    const secret = await enable(ctx, 'marie');
    const other = new AuthService({
      store: ctx.store,
      hashParams: CHEAP_SCRYPT,
      now: ctx.now,
      totpKey: deriveTotpKey('autre phrase'),
    });
    const app = buildApp({ version: '1', auth: other, audit: ctx.audit });
    const { challenge } = (
      await post(app, '/api/auth/login', { username: 'marie', password: TEST_PASSWORD })
    ).json() as { challenge: string };
    const res = await post(app, '/api/auth/login/totp', {
      challenge,
      code: totp(secret, ctx.now()),
    });
    expect(res.statusCode).toBe(503);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});
