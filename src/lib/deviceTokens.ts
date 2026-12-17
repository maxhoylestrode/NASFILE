import crypto from 'crypto';

/**
 * Desktop app ("device") credentials. Tokens carry a recognisable prefix
 * so requireAuth can tell them apart from JWTs without trying to parse
 * them, and so a leaked one is easy to spot in logs or a secret scanner.
 * Only the SHA-256 hash is stored, same as invite and share tokens.
 */
export const DEVICE_TOKEN_PREFIX = 'silo_dev_';

export function generateDeviceToken(): string {
  return DEVICE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

export function hashSecret(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generatePollSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// No 0/O/1/I/L: the code is read off one screen and typed or compared
// on another, so ambiguous characters are out.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** e.g. "K7QM-2HXP". 31^8 ≈ 850 billion; it also expires in 10 minutes. */
export function generateUserCode(): string {
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]; // unbiased
    if (i === 3) code += '-';
  }
  return code;
}

export function normaliseUserCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : input.toUpperCase();
}
