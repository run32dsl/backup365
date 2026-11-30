import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  deriveTotpKey,
  hotp,
  matchTotp,
  newTotpSecret,
  openTotpSecret,
  sealTotpSecret,
  totp,
  type TotpAlgorithm,
} from './totp.js';

// Clés de l'annexe B de la RFC 6238 : « 12345678901234567890 » répété à la taille du hachage.
const KEYS: Record<TotpAlgorithm, Buffer> = {
  sha1: Buffer.from('12345678901234567890'),
  sha256: Buffer.from('12345678901234567890123456789012'),
  sha512: Buffer.from('1234567890'.repeat(6) + '1234'),
};

// Annexe B de la RFC 6238 : instant (s), algorithme, code à 8 chiffres.
const RFC6238: readonly [number, TotpAlgorithm, string][] = [
  [59, 'sha1', '94287082'],
  [59, 'sha256', '46119246'],
  [59, 'sha512', '90693936'],
  [1111111109, 'sha1', '07081804'],
  [1111111109, 'sha256', '68084774'],
  [1111111109, 'sha512', '25091201'],
  [1111111111, 'sha1', '14050471'],
  [1111111111, 'sha256', '67062674'],
  [1111111111, 'sha512', '99943326'],
  [1234567890, 'sha1', '89005924'],
  [1234567890, 'sha256', '91819424'],
  [1234567890, 'sha512', '93441116'],
  [2000000000, 'sha1', '69279037'],
  [2000000000, 'sha256', '90698825'],
  [2000000000, 'sha512', '38618901'],
  [20000000000, 'sha1', '65353130'],
  [20000000000, 'sha256', '77737706'],
  [20000000000, 'sha512', '47863826'],
];

describe('code temporaire (RFC 6238)', () => {
  it.each(RFC6238)('passes the RFC 6238 vector at %i s with %s', (sec, algorithm, code) => {
    expect(totp(KEYS[algorithm], sec * 1000, 8, algorithm)).toBe(code);
  });

  it('passes the RFC 4226 HOTP vectors (6 digits, counters 0 to 9)', () => {
    const expected = [
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ];
    expect(expected.map((_, counter) => hotp(KEYS.sha1, counter))).toEqual(expected);
  });

  it('uses node:crypto only, and the root package.json declares no runtime dependency', () => {
    const source = readFileSync(new URL('./totp.ts', import.meta.url), 'utf8');
    expect([...source.matchAll(/from '([^']+)'/g)].map((m) => m[1])).toEqual(['node:crypto']);
    const root = JSON.parse(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
    ) as { dependencies?: unknown };
    expect(root.dependencies).toBeUndefined();
  });

  it('accepts the current step and one step either side, nothing further', () => {
    const now = 1_700_000_000_000;
    const key = KEYS.sha1;
    for (const shift of [-30_000, 0, 30_000]) {
      expect(matchTotp(key, totp(key, now + shift), now), String(shift)).toBeDefined();
    }
    expect(matchTotp(key, totp(key, now + 90_000), now)).toBeUndefined();
    expect(matchTotp(key, totp(key, now - 90_000), now)).toBeUndefined();
  });

  it('refuses a code that is not exactly 6 digits', () => {
    const now = 1_700_000_000_000;
    const code = totp(KEYS.sha1, now);
    for (const bad of ['', '12345', `${code}0`, 'abcdef', ` ${code}`]) {
      expect(matchTotp(KEYS.sha1, bad, now), bad).toBeUndefined();
    }
  });
});

describe('base32 (RFC 4648)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('encodes %j as %s, and back', (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded)?.toString()).toBe(plain);
  });

  it('round-trips a new secret, ignores case and spaces, rejects other characters', () => {
    const secret = newTotpSecret();
    const text = base32Encode(secret);
    expect(text).toHaveLength(32);
    expect(base32Decode(text.toLowerCase().replace(/(.{4})/g, '$1 '))).toEqual(secret);
    expect(base32Decode('AB1C')).toBeUndefined();
  });
});

describe('secret chiffré au repos', () => {
  const key = deriveTotpKey('phrase de chiffrement de test');
  const secret = newTotpSecret();

  it('stores neither the secret nor its base32 text, and opens back to the secret', () => {
    const sealed = sealTotpSecret(key, 7, secret);
    expect(sealed).not.toContain(base32Encode(secret));
    expect(sealed).not.toContain(secret.toString('hex'));
    expect(sealed).not.toContain(secret.toString('base64url'));
    expect(openTotpSecret(key, 7, sealed)).toEqual(secret);
    // Nonce aléatoire : deux chiffrements du même secret diffèrent.
    expect(sealTotpSecret(key, 7, secret)).not.toBe(sealed);
  });

  it('refuses another key, another account, or an altered value', () => {
    const sealed = sealTotpSecret(key, 7, secret);
    expect(openTotpSecret(deriveTotpKey('autre phrase'), 7, sealed)).toBeUndefined();
    expect(openTotpSecret(key, 8, sealed)).toBeUndefined();
    const parts = sealed.split('$');
    const flipped = parts[3]!.startsWith('A') ? `B${parts[3]!.slice(1)}` : `A${parts[3]!.slice(1)}`;
    expect(openTotpSecret(key, 7, [...parts.slice(0, 3), flipped].join('$'))).toBeUndefined();
    expect(openTotpSecret(key, 7, [...parts.slice(0, 2), 'AAAA', parts[3]].join('$'))).toBe(
      undefined,
    );
    expect(openTotpSecret(key, 7, 'clair')).toBeUndefined();
  });
});
