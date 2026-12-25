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

/**
 * A key that has ended, or ends within 5 days, gets a new expiry if its Pro is still on. Quiet.
 * 'renewed': a fresh key is saved. 'ended': ClaudeKit answered with no new key (the Pro ended, or the
 * renewal isn't recorded yet). 'offline': no answer. 'not-due': no key, a bad one, or not near its end.
 * The saved key is never removed or changed unless a valid fresh one arrives.
 * @returns {Promise<'renewed' | 'ended' | 'offline' | 'not-due'>}
 */
export async function renewKey(env, fetchImpl, now = Date.now()) {
  const token = readKey(env);
  if (!token) return 'not-due';
  const checked = checkKey(token, now);
  const exp = checked.payload ? Date.parse(checked.payload.exp) : NaN;
  if (checked.reason === 'signature' || checked.reason === 'format') return 'not-due';
  if (Number.isFinite(exp) && exp - now > REFRESH_BEFORE_MS) return 'not-due';
  const result = await fetchJson(fetchImpl, `${apiBase(env)}/v1/terminal/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: token }),
  }, 2500);
  const fresh = result?.body?.key;
  if (typeof fresh === 'string' && checkKey(fresh, now).ok) {
    saveKey(fresh, env);
    return 'renewed';
  }
  // Rate limited or a server error is no answer about this Pro.
  if (!result || result.status === 429 || result.status >= 500) return 'offline';
  return 'ended';
}

export async function refreshKeyIfDue(env, fetchImpl, now = Date.now()) {
  return (await renewKey(env, fetchImpl, now)) === 'renewed';
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * 0.5.1: whether the status line should start a background renewal now. A key renews by itself near its
 * end, so a payer who mostly sees the status line and the automatic "Claude is back" keeps Pro there too
 * (0.5.0 renewed only from Pro-only commands). Spaced out: every 6 hours in the key's last 5 days, every
 * 15 minutes for 6 hours after it ends (a renewal charge takes a moment to be recorded), hourly to 3
 * days, daily to 30 days, then only when someone runs a command that needs Pro.
 */
export function backgroundRenewalDue(env, lastTry, now = Date.now()) {
  const token = readKey(env);
  if (!token) return false;
  const checked = checkKey(token, now);
  if (checked.reason === 'signature' || checked.reason === 'format') return false;
  const exp = Date.parse(checked.payload?.exp ?? '');
  if (!Number.isFinite(exp)) return false;
  const left = exp - now;
  if (left > REFRESH_BEFORE_MS || -left > 30 * DAY_MS) return false;
  const gap = left > 0 ? 6 * HOUR_MS : -left < 6 * HOUR_MS ? 15 * 60 * 1000 : -left < 3 * DAY_MS ? HOUR_MS : DAY_MS;
  const tried = Date.parse(lastTry ?? '');
  return !(Number.isFinite(tried) && tried <= now && now - tried < gap);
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

/**
 * Jan 1, 2027 00:00 India time: Pro's 7 free days come at checkout, on both new plans (the API, the website and the
 * extension switch at the same moment).
 * The offer's own change time leads while the backend sends one, so a moved date moves the line.
 */
export const CHECKOUT_TRIAL_FROM = '2026-12-31T18:30:00Z';
/** The 7-day line under the price. */
export const CHECKOUT_TRIAL_LINE = 'Pro comes with 7 days free at checkout. Cancel within 7 days and you pay nothing.';

/** The 7-day line from the switch on; '' before it. */
export function checkoutTrialLine(offer, now = Date.now()) {
  const at = Date.parse(offer?.priceChange?.at ?? '');
  return now >= (Number.isFinite(at) ? at : Date.parse(CHECKOUT_TRIAL_FROM)) ? CHECKOUT_TRIAL_LINE : '';
}

/**
 * "Holiday price: $20 for your first year (then $28/year), until Dec 31." or today's prices; from Jan 1, 2027
 * 00:00 IST followed by the checkout's 7 free days.
 */
export function offerLine(offer, now = Date.now()) {
  const prices = offer?.prices;
  const yearly = Number(prices?.yearlyCents);
  const monthly = Number(prices?.monthlyCents);
  const yo = offer?.yearlyOffer;
  const trial = checkoutTrialLine(offer, now);
  const withTrial = (line) => (trial ? `${line} ${trial}` : line);
  if (yo && Number.isFinite(Number(yo.priceCents)) && Date.parse(yo.endsAt) > now) {
    const ends = new Date(yo.endsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return withTrial(`${yo.name}: ${dollars(Number(yo.priceCents))} for your first year${Number.isFinite(yearly) ? ` (then ${dollars(yearly)}/year)` : ''}, until ${ends}.${Number.isFinite(monthly) ? ` Or ${dollars(monthly)}/month.` : ''}`);
  }
  if (Number.isFinite(yearly) && Number.isFinite(monthly)) return withTrial(`${dollars(yearly)}/year or ${dollars(monthly)}/month.`);
  return withTrial('See prices at claudekit.app/pricing.');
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
