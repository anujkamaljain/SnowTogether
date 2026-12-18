import { createHash, randomBytes, randomInt } from 'node:crypto';
import { INVITE_ALPHABET, INVITE_CODE_LENGTH } from '@snowtogether/shared';

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Server-generated ids: `p_…` players, `v_…` villages, `m_…` matches, `c_…` local connections, `g_…` gifts. */
export function newId(prefix: 'p' | 'v' | 'm' | 'c' | 'g', length = 14): string {
  const bytes = randomBytes(length);
  let out = `${prefix}_`;
  for (let i = 0; i < length; i++) out += ID_ALPHABET[bytes[i]! % ID_ALPHABET.length];
  return out;
}

export function newInviteCode(): string {
  let s = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) s += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  return s;
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function inviteHash(code: string): string {
  return sha256Hex(`invite:${code.toUpperCase()}`);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function randomSeed(): number {
  return randomInt(1, 2 ** 31 - 1);
}
