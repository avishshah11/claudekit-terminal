// ClaudeKit Pro in the terminal (Terminal Pro, Dec 2026): "see your limits free; act on them with
// Pro", the same rule as the browser extension, and one licence for both.
//   Free: the status line's numbers, usage, week, prompts and packs, tokens, pins, map, docs, brief,
//         the run-out time once a limit is 70% used, and search and export of the last 7 days.
//   Pro:  the run-out time from 20% and replies left, notify, all-time search and export, JSON
//         export and --turns ranges, backup (and --auto), fork, reference, brief --start.
// (Free includes a run-out time, search and export of recent chats; Pro adds history.)
// People who used ClaudeKit in the terminal before 0.3.0 keep everything until Jan 31, 2027.

import { checkKey, readKey, saveKey } from './license.js';
import { apiBase } from './telemetry.js';
import { grandfathered } from './terminal-state.js';

export const PRO_FEATURES = {
  forecast: 'The early run-out forecast and replies left',
  notify: '"Claude is back" notifications',
  search_history: 'Searching chats older than 7 days',
  export_history: 'Exporting chats older than 7 days',
  export: 'JSON export and --turns ranges',
  backup: 'Chat backups',
  backup_warning: 'Chat backups',
  backup_auto: 'Automatic chat backups',
  fork: 'Forking a chat',
  reference: 'Reference chats',
  brief_start: 'Starting a session from a brief',
};

const REFRESH_BEFORE_MS = 5 * 24 * 60 * 60 * 1000;

/**
 * What Pro this terminal has, offline.
 * @returns {{ pro: boolean, via: 'key' | 'grandfather' | null, trial: boolean, exp: string | null, key: 'none' | 'ok' | 'expired' | 'invalid' }}
 */
export function proStatus(env, state, now = Date.now()) {
  const token = readKey(env);
  const checked = token ? checkKey(token, now) : null;
  const keyState = !token ? 'none' : checked.ok ? 'ok' : checked.reason === 'expired' ? 'expired' : 'invalid';
  if (checked?.ok) return { pro: true, via: 'key', trial: checked.payload.trial, exp: checked.payload.exp, key: keyState };
  if (grandfathered(state, now)) return { pro: true, via: 'grandfather', trial: false, exp: state.grandfatherUntil, key: keyState };
  return { pro: false, via: null, trial: Boolean(checked?.payload?.trial), exp: checked?.payload?.exp ?? null, key: keyState };
}

async function fetchJson(fetchImpl, url, init = {}, timeoutMs = 4000) {
  if (typeof fetchImpl !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A key that has ended, or ends within 5 days, gets a new expiry if its Pro is still on. Quiet. */
export async function refreshKeyIfDue(env, fetchImpl, now = Date.now()) {
  const token = readKey(env);
  if (!token) return false;
  const checked = checkKey(token, now);
  const exp = checked.payload ? Date.parse(checked.payload.exp) : NaN;
  if (checked.reason === 'signature' || checked.reason === 'format') return false;
  if (Number.isFinite(exp) && exp - now > REFRESH_BEFORE_MS) return false;
  const result = await fetchJson(fetchImpl, `${apiBase(env)}/v1/terminal/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: token }),
  }, 2500);
  const fresh = result?.body?.key;
  if (typeof fresh === 'string' && checkKey(fresh, now).ok) {
    saveKey(fresh, env);
    return true;
  }
  return false;
}

const TEAM_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A Team Pro code (CK-TEAM-XXXX-XXXX-XXXX), read like the server reads it; null for anything else. */
export function teamCode(raw) {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  let text = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!text.startsWith('CKTEAM')) return null;
  text = text.slice(6).replace(/O/g, '0').replace(/[IL]/g, '1');
  return text.length === 12 && [...text].every((c) => TEAM_CODE_ALPHABET.includes(c)) ? text : null;
}

/** Redeem a team code for this terminal's install id. { ok, endsAt } or { ok: false, error }. */
export async function redeemTeamCode(env, fetchImpl, installId, code) {
  const result = await fetchJson(fetchImpl, `${apiBase(env)}/v1/team/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ installId, code }),
  });
  if (!result) return { ok: false, error: 'Could not reach ClaudeKit. Check your connection and try again.' };
  if (result.body?.ok === true) return { ok: true, endsAt: result.body.endsAt ?? null };
  return { ok: false, error: typeof result.body?.error === 'string' ? result.body.error : 'Could not use that code.' };
}

/** Ask the backend for this install's key (after a checkout from the terminal). */
export async function fetchKeyFor(env, fetchImpl, installId) {
  const result = await fetchJson(fetchImpl, `${apiBase(env)}/v1/terminal/key?installId=${encodeURIComponent(installId)}`);
  const key = result?.body?.key;
  return typeof key === 'string' ? key : null;
}

/** The running yearly offer and prices, for `pro` (null offline). */
export async function fetchOffer(env, fetchImpl) {
  const result = await fetchJson(fetchImpl, `${apiBase(env)}/v1/offer`, {}, 2500);
  return result?.body && typeof result.body === 'object' ? result.body : null;
}

const dollars = (cents) => (cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`);

/** "Holiday price: $20 for your first year (then $28/year), until Dec 31." or today's prices. */
export function offerLine(offer) {
  const prices = offer?.prices;
  const yearly = Number(prices?.yearlyCents);
  const monthly = Number(prices?.monthlyCents);
  const yo = offer?.yearlyOffer;
  if (yo && Number.isFinite(Number(yo.priceCents)) && Date.parse(yo.endsAt) > Date.now()) {
    const ends = new Date(yo.endsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${yo.name}: ${dollars(Number(yo.priceCents))} for your first year${Number.isFinite(yearly) ? ` (then ${dollars(yearly)}/year)` : ''}, until ${ends}.${Number.isFinite(monthly) ? ` Or ${dollars(monthly)}/month.` : ''}`;
  }
  if (Number.isFinite(yearly) && Number.isFinite(monthly)) return `${dollars(yearly)}/year or ${dollars(monthly)}/month.`;
  return 'See prices at claudekit.app/pricing.';
}

/** The lines a Pro command prints when this terminal doesn't have Pro. */
const PLURAL = new Set(['forecast', 'notify', 'export', 'backup', 'backup_warning', 'backup_auto', 'reference']);

export function gateLines(feature, say, status) {
  const what = PRO_FEATURES[feature] ?? 'This';
  const lines = [`${what} ${PLURAL.has(feature) ? 'are' : 'is'} part of ClaudeKit Pro: one licence for the terminal and the browser extension.`];
  if (status.key === 'expired') lines.push(`Your Pro key ended on ${new Date(status.exp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}. Copy a new one from the ClaudeKit popup, or keep Pro: ${say} pro`);
  else lines.push(`Get it: ${say} pro   ·   Have a key? ${say} activate <key>`);
  return lines;
}
