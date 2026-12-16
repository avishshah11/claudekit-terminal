// The small file of usage numbers ClaudeKit keeps on your computer (~/.claudekit/usage.json):
// percent used, reset times, when each reading was taken, the model family, and short numbers
// for the session and prompt (hashes of Claude Code's random ids). No chat text. Nothing is sent
// anywhere. Turn it off with --no-history or CLAUDEKIT_NO_HISTORY=1. 0.5.0 also keeps the weekly % at each of
// the last 6 weekly resets ("weeks"), for `where`.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { DAY_MS } from './format.js';
import { modelFamily, sameWindow, shortHash } from './insights.js';
import { usagePath } from './paths.js';
import { keptWeeks } from './where.js';

const KEEP_MS = 8 * DAY_MS;
const MAX_READINGS = 4000;
const MAX_HITS = 100;
// One summary per day, kept 90 days (history can't be filled in later): the
// day's peak 5-hour and weekly %, and its limit hits. Numbers only.
const KEEP_DAYS = 90;
const QUIET_MS = 10 * 60 * 1000; // an unchanged reading is kept again only after this long

export function emptyState() {
  return { v: 1, readings: [], hits: [], days: [], weeks: [] };
}

/** "2026-12-04" in this computer's time zone. */
export function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function historyEnabled(argv = [], env = {}) {
  if (Array.isArray(argv) && argv.includes('--no-history')) return false;
  return !(env && typeof env.CLAUDEKIT_NO_HISTORY === 'string' && env.CLAUDEKIT_NO_HISTORY !== '' && env.CLAUDEKIT_NO_HISTORY !== '0');
}

export function loadState(env = process.env) {
  try {
    const data = JSON.parse(readFileSync(usagePath(env), 'utf8'));
    if (!data || typeof data !== 'object') return emptyState();
    return {
      v: 1,
      readings: Array.isArray(data.readings) ? data.readings.filter((r) => r && Number.isFinite(r.t)) : [],
      hits: Array.isArray(data.hits) ? data.hits.filter((h) => h && Number.isFinite(h.r)) : [],
      days: Array.isArray(data.days) ? data.days.filter((d) => d && typeof d.d === 'string') : [],
      weeks: Array.isArray(data.weeks) ? data.weeks.filter((w) => w && Number.isFinite(w.r) && Number.isFinite(w.w)) : [],
    };
  } catch {
    return emptyState();
  }
}

export function saveState(state, env = process.env) {
  const path = usagePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}

function num(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

function pct(value) {
  const n = num(value);
  return Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n)) * 10) / 10 : null;
}

function resetMs(value) {
  let n = num(value);
  if (!Number.isFinite(n) && typeof value === 'string') n = Date.parse(value);
  else if (Number.isFinite(n)) n = n > 1e12 ? n : n * 1000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function windowOf(rateLimits, key, now) {
  const win = rateLimits && typeof rateLimits === 'object' ? rateLimits[key] : null;
  if (!win || typeof win !== 'object') return { used: null, reset: null };
  const used = pct(win.used_percentage);
  const reset = resetMs(win.resets_at);
  if (used === null || (reset !== null && reset <= now)) return { used: null, reset: null };
  return { used, reset };
}

/** A reading from Claude Code's status line JSON. */
export function readingFromInput(data, now) {
  const five = windowOf(data?.rate_limits, 'five_hour', now);
  const week = windowOf(data?.rate_limits, 'seven_day', now);
  return {
    t: now,
    s: shortHash(data?.session_id),
    p: shortHash(data?.prompt_id),
    m: modelFamily(data?.model),
    h: five.used,
    hr: five.reset,
    w: week.used,
    wr: week.reset,
    c: pct(data?.context_window?.used_percentage),
  };
}

function sameNumbers(a, b) {
  return a.s === b.s && a.p === b.p && a.m === b.m && a.h === b.h && a.w === b.w && a.hr === b.hr && a.wr === b.wr;
}

/** Add a reading and any new limit hit. Returns a new state; never mutates. */
export function addReading(state, reading) {
  const now = reading.t;
  const readings = state.readings.filter((r) => r.t >= now - KEEP_MS && r.t <= now + 60_000);
  const last = readings.at(-1);
  const hasLimits = reading.h !== null || reading.w !== null;
  if (hasLimits && (!last || !sameNumbers(last, reading) || now - last.t >= QUIET_MS)) readings.push(reading);
  const hits = [...state.hits];
  const noteHit = (k, used, reset) => {
    if (used === null || used < 100 || reset === null) return;
    if (hits.some((h) => h.k === k && sameWindow(h.r, reset))) return;
    hits.push({ k, at: now, r: reset });
  };
  const before = hits.length;
  noteHit('5h', reading.h, reading.hr);
  noteHit('week', reading.w, reading.wr);
  // The day's summary: peaks and limit hits.
  const days = Array.isArray(state.days) ? state.days.map((d) => ({ ...d })) : [];
  if (hasLimits) {
    const key = localDay(now);
    let today = days.find((d) => d.d === key);
    if (!today) {
      today = { d: key, h: null, w: null, hits: 0 };
      days.push(today);
    }
    if (reading.h !== null) today.h = Math.max(today.h ?? 0, reading.h);
    if (reading.w !== null) today.w = Math.max(today.w ?? 0, reading.w);
    today.hits += hits.length - before;
  }
  const oldest = localDay(now - KEEP_DAYS * DAY_MS);
  const kept = readings.slice(-MAX_READINGS);
  return {
    v: 1,
    readings: kept,
    hits: hits.slice(-MAX_HITS),
    days: days.filter((d) => d.d > oldest).sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-KEEP_DAYS),
    // 0.5.0: the weekly % at each reset (the highest reading of each weekly window), the last 6.
    weeks: keptWeeks({ weeks: state.weeks, readings: [...kept, ...(reading.w !== null && reading.wr !== null ? [reading] : [])] }),
  };
}

/** Load, add this status line reading, save. Returns the new state. Throws on I/O errors. */
export function recordReading(data, now, env = process.env) {
  const reading = readingFromInput(data, now);
  const before = loadState(env);
  const after = addReading(before, reading);
  if (after.readings.length !== before.readings.length || after.hits.length !== before.hits.length || after.readings.at(-1) !== before.readings.at(-1) || JSON.stringify(after.days.at(-1)) !== JSON.stringify(before.days?.at(-1)) || JSON.stringify(after.weeks) !== JSON.stringify(before.weeks)) {
    saveState(after, env);
  }
  return { state: after, reading };
}

/** The newest reading with limits in it, or null. */
export function latestReading(state) {
  return state.readings.filter((r) => r.h !== null || r.w !== null).at(-1) ?? null;
}
