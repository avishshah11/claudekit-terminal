// What ClaudeKit works out from the usage numbers it keeps (see state.js): what each prompt cost,
// when you run out at this pace, replies left, what a chat cost of your week, days without a
// limit, and your Claude week. Pure: every function takes the readings and the time.
//
// A reading (short keys keep the file small):
//   t   when it was taken, epoch ms
//   s   short number for the session (a hash of Claude Code's random session id)
//   p   short number for the prompt (a hash of Claude Code's random prompt id), 0 when unknown
//   m   model family: 'opus' | 'sonnet' | 'haiku' | 'fable' | 'other'
//   h   5-hour session % used (one decimal) or null;  hr  its reset, epoch ms, or null
//   w   weekly % used or null;                        wr  its reset, epoch ms, or null
//   c   context window % used or null
// A limit hit: { k: '5h' | 'week', at: epoch ms, r: that window's reset, epoch ms }

import { DAY_MS, HOUR_MS } from './format.js';

const WINDOW_SLACK_MS = 2 * 60 * 1000;

export function sameWindow(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= WINDOW_SLACK_MS;
}

/** FNV-1a, 32 bit: turns a random id into a short number. */
export function shortHash(value) {
  if (typeof value !== 'string' || value === '') return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0 || 1;
}

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];

export function modelFamily(model) {
  const text = `${model?.id ?? ''} ${model?.display_name ?? ''}`.toLowerCase();
  return FAMILIES.find((f) => text.includes(f)) ?? 'other';
}

export const familyLabel = (family) => (family === 'other' ? 'Other' : family[0].toUpperCase() + family.slice(1));

function sortByTime(readings) {
  return [...readings].sort((a, b) => a.t - b.t);
}

/**
 * The cost of each prompt, as a share of the 5-hour session: the highest reading during the
 * prompt minus the last reading before it started, in the same 5-hour window. Limits are shared
 * by everything on the account, so this is "since your previous prompt", an estimate.
 * @returns {{ s: number, p: number, m: string, cost: number, t: number }[]} oldest first
 */
export function promptCosts(readings) {
  const sorted = sortByTime(readings).filter((r) => Number.isFinite(r.h) && Number.isFinite(r.hr) && r.p);
  const groups = new Map();
  sorted.forEach((r, i) => {
    const key = `${r.s}:${r.p}`;
    const group = groups.get(key);
    if (!group) groups.set(key, { i, s: r.s, p: r.p, m: r.m, hr: r.hr, top: r.h, t: r.t });
    else if (sameWindow(r.hr, group.hr)) {
      group.top = Math.max(group.top, r.h);
      group.t = r.t;
    }
  });
  const costs = [];
  for (const group of groups.values()) {
    // The last reading before this prompt started, in the same window.
    let base = null;
    for (let j = group.i - 1; j >= 0; j -= 1) {
      if (sameWindow(sorted[j].hr, group.hr)) {
        base = sorted[j].h;
        break;
      }
    }
    if (base === null) continue;
    costs.push({ s: group.s, p: group.p, m: group.m, cost: Math.max(0, round1(group.top - base)), t: group.t });
  }
  return costs.sort((a, b) => a.t - b.t);
}

/** What the current prompt has cost so far (or cost, once done). null when unknown. */
export function currentPromptCost(readings, cur) {
  if (!cur?.p) return null;
  const match = promptCosts(readings).find((c) => c.s === cur.s && c.p === cur.p);
  return match ? match.cost : null;
}

/**
 * About how many more prompts the session has at your pace on this model: the average of the
 * last 5 finished prompts on the same model (3 or more needed).
 */
export function repliesLeft(readings, cur) {
  if (!Number.isFinite(cur?.h)) return null;
  const done = promptCosts(readings).filter((c) => c.m === cur.m && !(c.s === cur.s && c.p === cur.p) && c.cost > 0);
  const recent = done.slice(-5);
  if (recent.length < 3) return null;
  const avg = recent.reduce((sum, c) => sum + c.cost, 0) / recent.length;
  if (avg <= 0) return null;
  return Math.max(0, Math.floor((100 - cur.h) / avg));
}

/** Average cost of a prompt per model family, from finished prompts (2 or more each). */
export function modelCosts(readings) {
  const by = new Map();
  for (const c of promptCosts(readings)) {
    if (!by.has(c.m)) by.set(c.m, []);
    by.get(c.m).push(c.cost);
  }
  return [...by.entries()]
    .filter(([, list]) => list.length >= 2)
    .map(([m, list]) => ({ m, avg: list.reduce((a, b) => a + b, 0) / list.length, n: list.length }))
    .sort((a, b) => b.avg - a.avg);
}

/**
 * When a window runs out at the recent pace.
 * @param {'h'|'w'} key  'h' for the 5-hour session (pace over the last hour), 'w' for the week (last day)
 * @returns {{ runsOutAt: number } | { lasts: true } | null}
 */
export function forecast(readings, cur, key = 'h') {
  const resetKey = key === 'h' ? 'hr' : 'wr';
  const used = cur?.[key];
  const reset = cur?.[resetKey];
  if (!Number.isFinite(used) || !Number.isFinite(reset)) return null;
  if (used >= 100) return null;
  const lookback = key === 'h' ? HOUR_MS : DAY_MS;
  const minSpan = key === 'h' ? 10 * 60 * 1000 : 2 * HOUR_MS;
  const inWindow = sortByTime(readings).filter(
    (r) => Number.isFinite(r[key]) && sameWindow(r[resetKey], reset) && r.t >= cur.t - lookback && r.t <= cur.t,
  );
  if (inWindow.length === 0) return null;
  const first = inWindow[0];
  const span = cur.t - first.t;
  if (span < minSpan) return null;
  const rise = used - first[key];
  if (rise <= 0) return { lasts: true };
  const runsOutAt = cur.t + ((100 - used) / rise) * span;
  return runsOutAt >= reset ? { lasts: true } : { runsOutAt };
}

/** The weekly window is 7 days long; it began a week before its reset. */
export const WEEK_MS = 7 * DAY_MS;

/**
 * 0.4: when the weekly limit runs out at your pace this week, or what % it reaches by the reset.
 * The pace is the average since the window began (used / time elapsed), not the last hour or day:
 * a working day's pace stretched over the nights and weekend would run out far too early. Needs a
 * day of the window behind it. Null when there's nothing honest to say.
 * @returns {{ runsOutAt: number } | { atReset: number } | null}
 */
export function weeklyForecast(cur, now) {
  const used = cur?.w;
  const reset = cur?.wr;
  if (!Number.isFinite(used) || !Number.isFinite(reset) || used >= 100 || used <= 0 || reset <= now) return null;
  const elapsed = now - (reset - WEEK_MS);
  if (elapsed < DAY_MS || elapsed > WEEK_MS) return null;
  const perMs = used / elapsed;
  const atReset = used + perMs * (reset - now);
  if (atReset >= 100) return { runsOutAt: now + (100 - used) / perMs };
  return { atReset: Math.round(atReset) };
}

/** What this chat (Claude Code session) has cost of your week so far. */
export function chatWeekCost(readings, cur) {
  if (!Number.isFinite(cur?.w) || !Number.isFinite(cur?.wr) || !cur.s) return null;
  const sorted = sortByTime(readings).filter((r) => Number.isFinite(r.w) && sameWindow(r.wr, cur.wr));
  const firstIdx = sorted.findIndex((r) => r.s === cur.s);
  if (firstIdx <= 0) return null;
  return Math.max(0, round1(cur.w - sorted[firstIdx - 1].w));
}

/** Days since the last limit hit ended (counted from its reset). null before the first hit. */
export function daysWithoutLimit(hits, now) {
  const list = Array.isArray(hits) ? hits.filter((h) => Number.isFinite(h.r)) : [];
  if (list.length === 0) return null;
  if (list.some((h) => h.r > now)) return 0;
  const last = Math.max(...list.map((h) => h.r));
  return Math.floor((now - last) / DAY_MS);
}

/**
 * Your Claude week: the last 7 days of weekly use by day.
 * @param {(d: Date) => string} dayKey  groups readings by local day
 */
export function weekRecap(readings, hits, now, dayKey) {
  const since = now - 7 * DAY_MS;
  const sorted = sortByTime(readings).filter((r) => r.t >= since && r.t <= now);
  const days = new Map();
  for (const r of sorted) {
    const key = dayKey(new Date(r.t));
    if (!days.has(key)) days.set(key, 0);
  }
  for (let i = 1; i < sorted.length; i += 1) {
    const a = sorted[i - 1];
    const b = sorted[i];
    if (!Number.isFinite(a.w) || !Number.isFinite(b.w) || !sameWindow(a.wr, b.wr)) continue;
    const rise = b.w - a.w;
    if (rise > 0) days.set(dayKey(new Date(b.t)), days.get(dayKey(new Date(b.t))) + rise);
  }
  let busiest = null;
  for (const [day, used] of days) {
    if (!busiest || used > busiest.used) busiest = { day, used: round1(used) };
  }
  const latest = sorted.filter((r) => Number.isFinite(r.w) && Number.isFinite(r.wr) && r.wr > now).at(-1) ?? null;
  return {
    daysActive: days.size,
    busiest: busiest && busiest.used > 0 ? busiest : null,
    byDay: [...days.entries()].map(([day, used]) => ({ day, used: round1(used) })),
    weekUsed: latest ? latest.w : null,
    weekResetsAt: latest ? latest.wr : null,
    limitHits: (Array.isArray(hits) ? hits : []).filter((h) => h.at >= since && h.at <= now).length,
    prompts: new Set(sorted.filter((r) => r.p).map((r) => `${r.s}:${r.p}`)).size,
  };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}
