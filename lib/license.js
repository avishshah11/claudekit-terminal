// The ClaudeKit Pro licence in the terminal (Terminal Pro, Dec 2026): one Pro for the browser
// extension and the terminal. A key looks like "ckp1.<payload>.<signature>": Ed25519, signed by
// ClaudeKit's backend, checked here offline against the public key below. No network is needed to
// check it; fetching or refreshing a key is the only time the network is used for the licence.

import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { kitDir } from './paths.js';
import { writeFileAtomic } from './terminal-state.js';

// The public half of the backend's TERMINAL_LICENSE_PRIVATE_KEY (SPKI, DER, base64).
export const LICENSE_PUBLIC_KEY = 'MCowBQYDK2VwAyEA+Hi+LLjwwx+O8TQUXrQPlQvvvgpv8s/5C+1R8SN2xko=';

const PREFIX = 'ckp1';
let publicKey = null;
let testPublicKey = null;

/** Tests only: check keys against another public key (the real one is above). */
export function useLicensePublicKeyForTests(pub) {
  testPublicKey = pub;
  publicKey = null;
}

function key(pub) {
  if (pub) return createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' });
  publicKey ??= createPublicKey({ key: Buffer.from(testPublicKey ?? LICENSE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
  return publicKey;
}

/**
 * Check a key. Pure apart from the crypto.
 * @returns {{ ok: true, payload: { kid: string, trial: boolean, exp: string } } | { ok: false, reason: 'format' | 'signature' | 'expired', payload?: object }}
 */
export function checkKey(token, now = Date.now(), pub) {
  if (typeof token !== 'string') return { ok: false, reason: 'format' };
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: 'format' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (!payload || typeof payload !== 'object' || typeof payload.exp !== 'string' || typeof payload.kid !== 'string') return { ok: false, reason: 'format' };
  let signed = false;
  try {
    signed = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key(pub), Buffer.from(parts[2], 'base64url'));
  } catch {
    signed = false;
  }
  if (!signed) return { ok: false, reason: 'signature' };
  const exp = Date.parse(payload.exp);
  const clean = { kid: payload.kid, trial: payload.trial === true, exp: payload.exp };
  if (!Number.isFinite(exp) || exp <= now) return { ok: false, reason: 'expired', payload: clean };
  return { ok: true, payload: clean };
}

const licensePath = (env) => join(kitDir(env), 'license.json');

export function readKey(env = process.env) {
  try {
    const data = JSON.parse(readFileSync(licensePath(env), 'utf8'));
    return typeof data?.key === 'string' ? data.key : null;
  } catch {
    return null;
  }
}

export function saveKey(token, env = process.env) {
  mkdirSync(kitDir(env), { recursive: true });
  const text = `${JSON.stringify({ key: token.trim() })}\n`;
  try {
    // 0.5.1: swapped in whole, so a status line reading it during a background renewal never sees half a key.
    writeFileAtomic(licensePath(env), text, { mode: 0o600 });
  } catch {
    writeFileSync(licensePath(env), text, { mode: 0o600 });
  }
}

export function forgetKey(env = process.env) {
  rmSync(licensePath(env), { force: true });
}
