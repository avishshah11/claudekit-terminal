// Anonymous usage counts, to see which commands and features get used.
// What is sent: this terminal's random id, the package version, and allowlisted words such as
// "command: search" or "pro_gate: notify". Never prompts, chat text, file paths, project names or
// the licence key. Nothing is sent until the notice has been shown once in a command (never from the
// status line alone), and nothing at all with `claudekit-terminal telemetry off`, DO_NOT_TRACK=1,
// CLAUDEKIT_TELEMETRY=0 or in CI.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { kitDir } from './paths.js';

const MAX_QUEUE = 200;
const queuePath = (env) => join(kitDir(env), 'events.json');

/** Said on the site's terminal page from 0.3.1: country only, no other detail. */
export const SITE_LINE = "Setups may appear on claudekit.app as 'someone in <country> set it up', with no other detail.";

export const TELEMETRY_NOTICE = (say) =>
  `ClaudeKit for the terminal sends anonymous usage counts (which commands run and when a Pro feature is asked for; never your chats, code, file paths or keys) so we can make it better. ${SITE_LINE} Turn it off any time: ${say} telemetry off (or set DO_NOT_TRACK=1).`;

/** For people who saw the notice before 0.3.1 said that. */
export const SITE_NOTICE = (say) => `New in 0.3.1: ${SITE_LINE} Turn usage counts off: ${say} telemetry off`;

export function apiBase(env = process.env) {
  return (env.CLAUDEKIT_API || 'https://api.claudekit.app').replace(/\/$/, '');
}

function truthy(value) {
  return typeof value === 'string' && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

/** Whether counts may be sent at all (the notice must have been shown, too). */
export function telemetryAllowed(env, state) {
  if (truthy(env.DO_NOT_TRACK) || truthy(env.CI) || env.CLAUDEKIT_TELEMETRY === '0') return false;
  if (state?.telemetry === false) return false;
  return state?.noticeShown?.telemetry === true;
}

function readQueue(env) {
  try {
    const list = JSON.parse(readFileSync(queuePath(env), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeQueue(env, list) {
  try {
    mkdirSync(kitDir(env), { recursive: true });
    writeFileSync(queuePath(env), JSON.stringify(list.slice(-MAX_QUEUE)));
  } catch {
    // Never in the way.
  }
}

/**
 * Queue one count, if allowed. `extra` may add a command's exit code (c), duration (ms) and the
 * names of the flags it was run with (f), never their values.
 */
export function track(env, state, event, detail = null, now = Date.now(), extra = {}) {
  if (!telemetryAllowed(env, state)) return;
  const list = readQueue(env);
  list.push({ e: event, ...(detail ? { d: detail } : {}), at: now, ...extra });
  writeQueue(env, list);
}

/** The flag names in argv ("--limit=5" → "limit"), never values or other words. */
export function flagNames(argv) {
  return [...new Set((argv ?? []).filter((a) => typeof a === 'string' && a.startsWith('--')).map((a) => a.slice(2).split('=')[0]))].slice(0, 10);
}

// 0.4 (Sales spec T2, F4): three more things, each one allow-listed word, never free text.
/** Where setup was started from (`setup --ref site`): sent once with setup. Anything else is "other". */
export const REFS = ['site', 'extension', 'plugin', 'readme', 'x', 'reddit', 'hn', 'github', 'other'];

export function readRef(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const word = value.trim().toLowerCase();
  return REFS.includes(word) ? word : 'other';
}

/** Setup's steps and the kinds of error it reports as `setup_error: <step>_<kind>` (never paths or messages). */
// 0.4.2: statusline = setup's own run of the status-line command it wrote; timeout = that run didn't finish in time.
export const SETUP_STEPS = ['settings', 'commands', 'alert', 'copy', 'key', 'statusline'];
export const SETUP_ERROR_KINDS = ['perm', 'node', 'parse', 'other', 'timeout'];

/** The kind of a setup error: no permission, Node too old, settings.json unreadable, or other. */
export function setupErrorKind(error) {
  const code = error?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EBUSY') return 'perm';
  if (code === 'CK_NODE') return 'node';
  if (code === 'CK_SETTINGS_PARSE') return 'parse';
  if (code === 'ETIMEDOUT') return 'timeout';
  return 'other';
}

export function setupErrorDetail(step, error) {
  return `${SETUP_STEPS.includes(step) ? step : 'settings'}_${setupErrorKind(error)}`;
}

/** The remove prompt's answers (Marketing, Dec 10; owner yes needed on the prompt text). */
export const REMOVE_REASONS = ['too_noisy', 'broken', 'not_needed', 'other'];

export function readRemoveReason(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === '') return null;
  if (/^[1-4]$/.test(text)) return REMOVE_REASONS[Number(text) - 1];
  return REMOVE_REASONS.includes(text) ? text : null;
}

/** OS family and Node major version, sent with each batch. */
export function runtimeInfo(platform = process.platform, nodeVersion = process.versions.node) {
  const os = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : platform === 'linux' ? 'linux' : 'other';
  return { os, node: Number.parseInt(String(nodeVersion), 10) || null };
}

const HOUR_MS = 60 * 60 * 1000;

/** Whether a command run should send now: about once an hour, sooner when 50 are queued. */
export function flushDue(env, state, now = Date.now()) {
  if (!telemetryAllowed(env, state)) return false;
  const last = Date.parse(state?.lastFlush ?? '');
  return !Number.isFinite(last) || now - last >= HOUR_MS || readQueue(env).length >= 50;
}

/** Drop anything queued (telemetry off). */
export function clearQueue(env) {
  writeQueue(env, []);
}

/** One queued count, as the server matches repeats: event, detail and the second it happened. */
const sentKey = (event) => `${event?.e}|${event?.d ?? ''}|${Math.floor(Number(event?.at) / 1000)}`;

/**
 * Send what is queued, 50 at a time. Never throws; gives up after `timeoutMs` (0.4.2: 10 s, from a
 * background job, so nobody waits). A count stays queued until the server has it, and the server
 * skips one it already stored, so a send that timed out after the server wrote it is safe to repeat.
 * Afterwards only the counts that were sent leave the queue (another job may have queued more, or
 * sent some, meanwhile).
 */
export async function flush(env, state, version, fetchImpl, timeoutMs = 10_000) {
  if (!telemetryAllowed(env, state) || typeof fetchImpl !== 'function') return 0;
  const list = readQueue(env);
  if (list.length === 0) return 0;
  const batch = list.slice(0, 50);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${apiBase(env)}/v1/terminal/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tid: state.id, v: version, ...runtimeInfo(), events: batch }),
      signal: controller.signal,
    });
    if (!response.ok) return 0;
    const sent = new Set(batch.map(sentKey));
    writeQueue(env, readQueue(env).filter((event) => !sent.has(sentKey(event))));
    return batch.length;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send these counts now, without the queue on disk (remove --all deletes ~/.claudekit; nothing may
 * be left behind). Same rules as flush. Never throws.
 */
export async function sendNow(env, state, version, fetchImpl, events, timeoutMs = 5000) {
  if (!telemetryAllowed(env, state) || typeof fetchImpl !== 'function' || !Array.isArray(events) || events.length === 0) return 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${apiBase(env)}/v1/terminal/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tid: state.id, v: version, ...runtimeInfo(), events: events.slice(0, 50) }),
      signal: controller.signal,
    });
    return response.ok ? events.length : 0;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/** The status line's coarse daily signals: paid Claude plan or API, a limit hit, a usage band. */
export function statusSignals(data) {
  const limits = data?.rate_limits && typeof data.rate_limits === 'object' ? data.rate_limits : null;
  if (!limits) return ['plan_api'];
  const pct = (w) => (w && Number.isFinite(Number(w.used_percentage)) ? Number(w.used_percentage) : 0);
  const top = Math.max(pct(limits.five_hour), pct(limits.seven_day));
  const band = top >= 90 ? 'band_90' : top >= 75 ? 'band_75' : top >= 50 ? 'band_50' : top >= 25 ? 'band_25' : 'band_0';
  return ['plan_paid', band, ...(top >= 100 ? ['limit_hit'] : [])];
}
