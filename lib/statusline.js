// Pure formatting for the status line ClaudeKit prints inside Claude Code.
// No I/O, no network, no dependencies. Everything time-related is injectable
// (`now`, `formatTime`, `formatWeekday`) so tests are deterministic.
//
// Input shape (Claude Code statusLine stdin, see https://code.claude.com/docs/en/statusline):
//   model.display_name                     string
//   context_window.used_percentage         number, 0-100, or null early on
//   rate_limits.five_hour.used_percentage  number, 0-100
//   rate_limits.five_hour.resets_at        number, Unix epoch seconds
//   rate_limits.seven_day.used_percentage  number, 0-100
//   rate_limits.seven_day.resets_at        number, Unix epoch seconds
//   rate_limits.spend_limit                { used_percentage, used_usd, limit_usd } (gateway plans)
// `rate_limits` (and each window inside it) can be absent.
//
// `options.insights` (worked out by insights.js from the numbers ClaudeKit keeps) adds what the
// current prompt cost, when the session runs out at this pace, and replies left.

import { DAY_MS, formatDuration, formatShare, makeFormatters as makeAllFormatters } from './format.js';

export const FALLBACK = 'Claude';

const SEP = ' │ ';
const DOT = ' · ';

const ANSI = {
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  reset: '\x1b[0m',
};

/** Parse raw stdin text. Returns a plain object, or null for anything else. */
export function parseInput(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** Colors are on unless NO_COLOR is set (non-empty, per no-color.org) or --no-color is passed. */
export function colorEnabled(argv = [], env = {}) {
  if (Array.isArray(argv) && argv.includes('--no-color')) return false;
  if (env && typeof env.NO_COLOR === 'string' && env.NO_COLOR !== '') return false;
  return true;
}

/** Locale-aware short formatters. Defaults to the system locale and time zone. */
export function makeFormatters(opts = {}) {
  const { formatTime, formatWeekday } = makeAllFormatters(opts);
  return { formatTime, formatWeekday };
}

function toNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

/** Percent used, rounded and clamped to 0-100, or null when unusable. */
function readPercent(value) {
  const n = toNumber(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n)));
}

/** resets_at to epoch milliseconds. Docs say epoch seconds; ms and ISO strings are tolerated. */
function readResetMs(value) {
  let n = toNumber(value);
  if (!Number.isFinite(n) && typeof value === 'string') n = Date.parse(value);
  else if (Number.isFinite(n)) n = n > 1e12 ? n : n * 1000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function readWindow(rateLimits, key, now) {
  const win = rateLimits && typeof rateLimits === 'object' ? rateLimits[key] : null;
  if (!win || typeof win !== 'object') return null;
  const used = readPercent(win.used_percentage);
  if (used === null) return null;
  const resetMs = readResetMs(win.resets_at);
  // Claude Code drops a window once it resets; treat stale data the same way.
  if (resetMs !== null && resetMs <= now) return null;
  return { used, resetMs };
}

function readModel(data) {
  const model = data && typeof data.model === 'object' && data.model ? data.model : {};
  const name = typeof model.display_name === 'string' && model.display_name.trim()
    ? model.display_name
    : typeof model.id === 'string'
      ? model.id
      : '';
  // Keep it to one clean line: drop control characters (newlines, escape codes).
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 40);
  return clean || FALLBACK;
}

function colorFor(used) {
  if (used >= 90) return ANSI.red;
  if (used >= 70) return ANSI.yellow;
  return ANSI.green;
}

function paint(text, used, color) {
  return color ? `${colorFor(used)}${text}${ANSI.reset}` : text;
}

function modelPart(data, opts) {
  const name = readModel(data);
  const ctx = readPercent(data?.context_window?.used_percentage);
  if (ctx === null) return name;
  const shown = ctx >= 70 ? paint(`${ctx}%`, ctx, opts.color) : `${ctx}%`;
  return `${name}${DOT}ctx ${shown}`;
}

function sessionPart(win, opts) {
  const insights = opts.insights ?? {};
  let head = `5h ${paint(`${win.used}%`, win.used, opts.color)}`;
  if (Number.isFinite(insights.promptCost) && insights.promptCost > 0 && win.used < 100) {
    head += ` +${formatShare(insights.promptCost)}`;
  }
  const parts = [head];
  if (win.resetMs !== null) {
    parts.push(`${win.used >= 100 ? 'back' : 'resets'} ${opts.formatTime(new Date(win.resetMs))}`);
  }
  if (win.used >= 20 && win.used < 100 && Number.isFinite(insights.forecast?.runsOutAt)) {
    parts.push(`out ~${opts.formatTime(new Date(insights.forecast.runsOutAt))}`);
  }
  if (win.used >= 50 && win.used < 100 && Number.isFinite(insights.repliesLeft)) {
    parts.push(`~${insights.repliesLeft} ${insights.repliesLeft === 1 ? 'reply' : 'replies'} left`);
  }
  return parts.join(DOT);
}

function weeklyPart(win, opts) {
  const parts = [`week ${paint(`${win.used}%`, win.used, opts.color)}`];
  if (win.resetMs === null) return parts[0];

  const reset = new Date(win.resetMs);
  const when = `${opts.formatWeekday(reset)} ${opts.formatTime(reset)}`;
  if (win.used >= 100) return [...parts, `back ${when}`].join(DOT);
  parts.push(when);

  const left = 100 - win.used;
  const untilReset = win.resetMs - opts.now;
  if (untilReset < DAY_MS) {
    if (left >= 25) parts.push(`use it: resets in ${formatDuration(untilReset)}`);
  } else if (left > 0) {
    const perDay = left / (untilReset / DAY_MS);
    parts.push(perDay < 1 ? 'under 1%/day' : `~${Math.round(perDay)}%/day`);
  }
  return parts.join(DOT);
}

function spendPart(rateLimits, now, opts) {
  const win = readWindow(rateLimits, 'spend_limit', now);
  if (!win) return null;
  const limit = toNumber(rateLimits.spend_limit.limit_usd);
  const of = Number.isFinite(limit) && limit > 0 ? ` of $${Math.round(limit)}` : '';
  return `spend ${paint(`${win.used}%`, win.used, opts.color)}${of}`;
}

/**
 * Build the status line. Never throws.
 * @param {string|object} input raw stdin text or an already-parsed object
 * @param {object} [options]
 * @param {number} [options.now] current time in epoch ms (default Date.now())
 * @param {boolean} [options.color] ANSI colors on/off (default true)
 * @param {(d: Date) => string} [options.formatTime] e.g. "3:10 PM"
 * @param {(d: Date) => string} [options.formatWeekday] e.g. "Thu"
 * @param {{promptCost?: number|null, forecast?: object|null, repliesLeft?: number|null}} [options.insights]
 * @param {boolean} [options.handoffHint] show "/ck-handoff" near a limit (the command is installed)
 * @param {string|null} [options.notice] a short notice for the end of the line (the Jan 31 carve-out)
 */
export function formatStatusLine(input, options = {}) {
  let model = FALLBACK;
  try {
    const data = parseInput(input);
    if (!data) return FALLBACK;
    model = readModel(data);

    const defaults = options.formatTime && options.formatWeekday ? null : makeFormatters();
    const opts = {
      now: Number.isFinite(options.now) ? options.now : Date.now(),
      color: options.color !== false,
      formatTime: options.formatTime || defaults.formatTime,
      formatWeekday: options.formatWeekday || defaults.formatWeekday,
      insights: options.insights && typeof options.insights === 'object' ? options.insights : null,
    };

    const segments = [modelPart(data, opts)];
    const session = readWindow(data.rate_limits, 'five_hour', opts.now);
    const weekly = readWindow(data.rate_limits, 'seven_day', opts.now);
    if (session) segments.push(sessionPart(session, opts));
    if (weekly) segments.push(weeklyPart(weekly, opts));
    const spend = spendPart(data.rate_limits, opts.now, opts);
    if (spend) segments.push(spend);
    const top = Math.max(session?.used ?? 0, weekly?.used ?? 0);
    if (options.handoffHint && top >= 90 && top < 100) segments.push('near limit: /ck-handoff');
    if (typeof options.notice === 'string' && options.notice) segments.push(options.notice);
    return segments.join(SEP);
  } catch {
    return model;
  }
}
