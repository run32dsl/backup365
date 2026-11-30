import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Code temporaire (RFC 6238, TOTP) calculé avec `node:crypto` seul : HMAC du compteur de pas de
 * 30 s (RFC 4226), troncature dynamique, 6 chiffres. SHA-1 par défaut, comme les applications
 * d'authentification courantes ; SHA-256 et SHA-512 servent aux vecteurs de test de la RFC.
 */
export const TOTP_STEP_SEC = 30;
export const TOTP_DIGITS = 6;
/** Pas acceptés de part et d'autre du pas courant : une horloge décalée de 30 s passe encore. */
const WINDOW = 1;
/** Taille du secret : 160 bits, la taille de sortie de SHA-1 (RFC 4226, § 4). */
const SECRET_BYTES = 20;

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32 (RFC 4648) sans remplissage : c'est le format que les applications acceptent. */
export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Décode une clé base32 (casse, espaces et `=` ignorés) ; `undefined` si un caractère est invalide. */
export function base32Decode(text: string): Buffer | undefined {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) return undefined;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Code HOTP (RFC 4226) du compteur donné. */
export function hotp(
  key: Buffer,
  counter: number,
  digits = TOTP_DIGITS,
  algorithm: TotpAlgorithm = 'sha1',
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, key).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Pas de temps (compteur TOTP) d'un instant en millisecondes. */
export const totpStep = (nowMs: number): number => Math.floor(nowMs / 1000 / TOTP_STEP_SEC);

/** Code TOTP (RFC 6238) à l'instant donné. */
export function totp(
  key: Buffer,
  nowMs: number,
  digits = TOTP_DIGITS,
  algorithm: TotpAlgorithm = 'sha1',
): string {
  return hotp(key, totpStep(nowMs), digits, algorithm);
}

/**
 * Pas de temps auquel `code` correspond (pas courant ± 1), sinon `undefined`. La comparaison est
 * en temps constant ; un code qui n'a pas exactement 6 chiffres est refusé sans calcul.
 */
export function matchTotp(key: Buffer, code: string, nowMs: number): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const current = totpStep(nowMs);
  let found: number | undefined;
  for (let step = current - WINDOW; step <= current + WINDOW; step += 1) {
    // Tous les pas sont calculés, même après une correspondance : la durée ne trahit rien.
    if (timingSafeEqual(Buffer.from(hotp(key, step)), Buffer.from(code))) found ??= step;
  }
  return found;
}

/** Secret aléatoire d'un nouveau compte. */
export const newTotpSecret = (): Buffer => randomBytes(SECRET_BYTES);

/** Clé de chiffrement des secrets au repos, dérivée de la phrase de chiffrement de la console. */
export function deriveTotpKey(passphrase: string): Buffer {
  return Buffer.from(hkdfSync('sha256', passphrase, '', 'backup365-totp-secret', 32));
}

const SEALED_PREFIX = 'v1';

/**
 * Chiffre un secret (AES-256-GCM, nonce aléatoire). L'identifiant du compte est lié au chiffré
 * (données authentifiées) : un secret recopié sur la ligne d'un autre compte ne s'ouvre pas.
 */
export function sealTotpSecret(key: Buffer, accountId: number, secret: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`account:${accountId}`));
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return [SEALED_PREFIX, iv, cipher.getAuthTag(), data]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('$');
}

/** Déchiffre un secret ; `undefined` si la valeur est altérée, d'un autre compte ou d'une autre clé. */
export function openTotpSecret(key: Buffer, accountId: number, sealed: string): Buffer | undefined {
  const [prefix, iv, tag, data, ...rest] = sealed.split('$');
  if (prefix !== SEALED_PREFIX || !iv || !tag || data === undefined || rest.length > 0) {
    return undefined;
  }
  const authTag = Buffer.from(tag, 'base64url');
  // Une étiquette tronquée affaiblirait l'authentification : seule la taille pleine est admise.
  if (authTag.length !== 16) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`account:${accountId}`));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
  } catch {
    return undefined;
  }
}
