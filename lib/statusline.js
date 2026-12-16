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
  const { formatTime, formatWeekday, formatHour } = makeAllFormatters(opts);
  return { formatTime, formatWeekday, formatHour };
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

// 0.4: every piece of the line is a part with a priority. The `compact` preset (the default) drops
// the lowest-priority parts until the line fits the pane, so it never wraps; `full` keeps them all
// (the 0.3 line); `limits` shows only the 5-hour and weekly limits. Parts at KEEP or above are
// never dropped.
export const PRESETS = ['compact', 'full', 'limits'];
export const DEFAULT_PRESET = 'compact';
const KEEP = 95;
const P = {
  fivePct: 100,
  weekPct: 95,
  handoff: 90,
  fiveReset: 85,
  fiveOut: 80,
  weekReset: 75,
  weekForecast: 70,
  replies: 65,
  spend: 60,
  ctx: 50,
  model: 45,
  promptCost: 40,
  weekBudget: 35,
  expiry: 30,
  notice: 20,
  // 0.5.0: "alert on (free once)" / "alert on" / the after-free gate, next to "back …": dropped first.
  limitNote: 10,
};

/** "minimal" is what the spec called compact; anything unknown is the default. */
export function readPreset(value) {
  if (value === 'minimal') return 'compact';
  return PRESETS.includes(value) ? value : DEFAULT_PRESET;
}

const part = (text, prio, extra = {}) => ({ text, prio, ...extra });

function modelSegment(data, opts) {
  const parts = [part(readModel(data), P.model)];
  const ctx = readPercent(data?.context_window?.used_percentage);
  if (ctx !== null) parts.push(part(`ctx ${ctx >= 70 ? paint(`${ctx}%`, ctx, opts.color) : `${ctx}%`}`, P.ctx));
  return parts;
}

function sessionSegment(win, opts) {
  const insights = opts.insights ?? {};
  // The prompt's cost rides on the % (it reads "5h 62% +3%"), so it's its own part, glued with a space.
  const parts = [part(`5h ${paint(`${win.used}%`, win.used, opts.color)}`, P.fivePct)];
  if (Number.isFinite(insights.promptCost) && insights.promptCost > 0 && win.used < 100) {
    parts.push(part(`+${formatShare(insights.promptCost)}`, P.promptCost, { glue: ' ' }));
  }
  if (win.resetMs !== null) {
    parts.push(part(`${win.used >= 100 ? 'back' : 'resets'} ${opts.formatTime(new Date(win.resetMs))}`, P.fiveReset));
    if (opts.limitNoteOn === '5h') parts.push(part(opts.limitNote, P.limitNote));
  }
  if (win.used >= 20 && win.used < 100 && Number.isFinite(insights.forecast?.runsOutAt)) {
    parts.push(part(`out ~${opts.formatTime(new Date(insights.forecast.runsOutAt))}`, P.fiveOut));
  }
  if (win.used >= 50 && win.used < 100 && Number.isFinite(insights.repliesLeft)) {
    parts.push(part(`~${insights.repliesLeft} ${insights.repliesLeft === 1 ? 'reply' : 'replies'} left`, P.replies, { limits: false }));
  }
  return parts;
}

function weeklySegment(win, opts) {
  const parts = [part(`week ${paint(`${win.used}%`, win.used, opts.color)}`, P.weekPct)];
  if (win.resetMs === null) return parts;

  const reset = new Date(win.resetMs);
  const when = `${opts.formatWeekday(reset)} ${opts.formatTime(reset)}`;
  if (win.used >= 100) {
    parts.push(part(`back ${when}`, P.weekReset));
    if (opts.limitNoteOn === 'week') parts.push(part(opts.limitNote, P.limitNote));
    return parts;
  }
  parts.push(part(when, P.weekReset));

  const left = 100 - win.used;
  const untilReset = win.resetMs - opts.now;
  if (untilReset < DAY_MS) {
    if (left >= 25) parts.push(part(`use it: resets in ${formatDuration(untilReset)}`, P.weekBudget, { limits: false }));
  } else if (left > 0) {
    const perDay = left / (untilReset / DAY_MS);
    parts.push(part(perDay < 1 ? 'under 1%/day' : `~${Math.round(perDay)}%/day`, P.weekBudget, { limits: false }));
  }
  // 0.4: where the week is heading at your pace (free from 70% used, Pro from 20%; the caller decides).
  const wf = opts.insights?.weekForecast;
  if (Number.isFinite(wf?.runsOutAt) && wf.runsOutAt < win.resetMs) {
    const at = new Date(wf.runsOutAt);
    parts.push(part(`out ~${opts.formatWeekday(at)} ${(opts.formatHour ?? opts.formatTime)(at)}`, P.weekForecast));
  } else if (Number.isFinite(wf?.atReset)) {
    parts.push(part(`~${Math.min(99, Math.max(0, Math.round(wf.atReset)))}% at reset`, P.weekForecast));
  }
  return parts;
}

function spendSegment(rateLimits, now, opts) {
  const win = readWindow(rateLimits, 'spend_limit', now);
  if (!win) return null;
  const limit = toNumber(rateLimits.spend_limit.limit_usd);
  const of = Number.isFinite(limit) && limit > 0 ? ` of $${Math.round(limit)}` : '';
  return [part(`spend ${paint(`${win.used}%`, win.used, opts.color)}${of}`, P.spend)];
}

/** How many columns text takes on screen: ANSI colour codes take none. */
export function visibleWidth(text) {
  // eslint-disable-next-line no-control-regex
  return [...String(text).replace(/\x1b\[[0-9;]*m/g, '')].length;
}

function render(segments) {
  return segments
    .map((parts) => parts.reduce((line, p, i) => (i === 0 ? p.text : `${line}${p.glue ?? DOT}${p.text}`), ''))
    .filter(Boolean)
    .join(SEP);
}

/** Drop the lowest-priority parts until the line fits `width` columns (or only kept parts are left). */
export function fitParts(segments, width) {
  let current = segments.map((parts) => [...parts]);
  if (!Number.isFinite(width) || width <= 0) return render(current);
  for (;;) {
    const line = render(current);
    if (visibleWidth(line) <= width) return line;
    let low = null;
    for (const parts of current) for (const p of parts) if (p.prio < KEEP && (!low || p.prio < low.prio)) low = p;
    if (!low) return line;
    current = current.map((parts) => parts.filter((p) => p !== low));
  }
}

/**
 * Build the status line. Never throws.
 * @param {string|object} input raw stdin text or an already-parsed object
 * @param {object} [options]
 * @param {number} [options.now] current time in epoch ms (default Date.now())
 * @param {boolean} [options.color] ANSI colors on/off (default true)
 * @param {(d: Date) => string} [options.formatTime] e.g. "3:10 PM"
 * @param {(d: Date) => string} [options.formatWeekday] e.g. "Thu"
 * @param {(d: Date) => string} [options.formatHour] e.g. "4 PM" (the weekly run-out time)
 * @param {{promptCost?: number|null, forecast?: object|null, repliesLeft?: number|null, weekForecast?: object|null}} [options.insights]
 * @param {boolean} [options.handoffHint] show "/ck-handoff" near a limit (the command is installed)
 * @param {string|null} [options.notice] a short notice for the end of the line (the Jan 31 carve-out)
 * @param {string|null} [options.expiry] the "Claude Code deletes N chats" note
 * @param {'compact'|'full'|'limits'} [options.preset] 0.4: which parts to show (default compact)
 * @param {number|null} [options.width] 0.4: the pane's width in columns; compact and limits fit it
 * @param {string|null} [options.limitNote] 0.5.0: said after "back …" at a limit ("alert on (free once)",
 *   "alert on", or the gate); dropped first when the line is too long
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
      formatHour: options.formatHour || options.formatTime || defaults?.formatHour || defaults?.formatTime,
      insights: options.insights && typeof options.insights === 'object' ? options.insights : null,
    };
    const preset = readPreset(options.preset);

    const session = readWindow(data.rate_limits, 'five_hour', opts.now);
    const weekly = readWindow(data.rate_limits, 'seven_day', opts.now);
    // The note goes with the limit that stopped Claude: the week's if both are at 100%.
    if (typeof options.limitNote === 'string' && options.limitNote) {
      opts.limitNote = options.limitNote;
      opts.limitNoteOn = weekly?.used >= 100 && weekly.resetMs !== null ? 'week' : session?.used >= 100 && session.resetMs !== null ? '5h' : null;
    }
    let segments = [];
    if (preset !== 'limits') segments.push(modelSegment(data, opts));
    if (session) segments.push(sessionSegment(session, opts));
    if (weekly) segments.push(weeklySegment(weekly, opts));
    if (preset !== 'limits') {
      const spend = spendSegment(data.rate_limits, opts.now, opts);
      if (spend) segments.push(spend);
    }
    const top = Math.max(session?.used ?? 0, weekly?.used ?? 0);
    if (options.handoffHint && top >= 90 && top < 100) segments.push([part('near limit: /ck-handoff', P.handoff)]);
    if (preset !== 'limits') {
      if (typeof options.notice === 'string' && options.notice) segments.push([part(options.notice, P.notice)]);
      if (typeof options.expiry === 'string' && options.expiry) segments.push([part(options.expiry, P.expiry)]);
    }
    if (preset === 'limits') {
      segments = segments.map((parts) => parts.filter((p) => p.limits !== false && p.prio !== P.promptCost));
      // No limits to show (an API plan, or before the first reply): the model name, as always.
      if (segments.length === 0) return model;
    }
    if (preset === 'full') return render(segments);
    return fitParts(segments, options.width);
  } catch {
    return model;
  }
}
