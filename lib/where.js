// 0.5.0: where your week went (`where`) and the once-a-day "since yesterday" line. Pure: everything
// here works from the readings ClaudeKit keeps (state.js), the time and, for `where`, a few numbers
// read from Claude Code's chat files (weekChats in transcripts.js). No I/O.
//
// What a reading can tell: Claude Code passes the weekly % from its own last API answer, so the %
// moves only when Claude Code gets an answer. A move ClaudeKit sees during Claude Code activity is
// put on the chat it was seen in. The first move ClaudeKit sees within 5 minutes of Claude Code
// starting again after 30 minutes or more with no activity also holds what was used meanwhile on
// claude.ai, the apps or other computers, so it goes to "outside Claude Code" (it can include that
// first answer's own cost: an estimate). Everything is a whole-percent estimate from Claude Code's
// own numbers.

import { DAY_MS, HOUR_MS } from './format.js';
import { WEEK_MS, familyLabel, sameWindow } from './insights.js';

/** No Claude Code activity for this long: the next move may hold use outside Claude Code. */
export const IDLE_MS = 30 * 60 * 1000;
/** After a quiet stretch, only a move within this long of the work starting again counts as outside use. */
const RESUME_MS = 5 * 60 * 1000;
/** Readings of two chats this close, back and forth: they ran at the same time. */
const TOGETHER_MS = 5 * 60 * 1000;
/** Weekly results kept in usage.json (the % at each reset). */
export const KEEP_WEEKS = 6;

/** "about 9%", or "under 1%" below 1 (whole percents, Marketing's rule). */
export function aboutShare(pct) {
  if (!Number.isFinite(pct) || pct < 1) return 'under 1%';
  return `about ${Math.round(pct)}%`;
}

/** "9%", or "under 1%" below 1. */
export function plainShare(pct) {
  if (!Number.isFinite(pct) || pct < 1) return 'under 1%';
  return `${Math.round(pct)}%`;
}

const byTime = (a, b) => a.t - b.t;

/** The current weekly window's readings, oldest first: the same reset as `cur`, up to now. */
export function windowReadings(readings, cur, now) {
  if (!Number.isFinite(cur?.w) || !Number.isFinite(cur?.wr)) return [];
  return readings.filter((r) => Number.isFinite(r.w) && sameWindow(r.wr, cur.wr) && r.t <= now).sort(byTime);
}

/**
 * Where this week's moves went.
 * @param {object[]} readings  every kept reading
 * @param {object} cur         the newest reading with a weekly %
 * @param {number} now
 * @param {(d: Date) => string} dayKey  local YYYY-MM-DD
 * @returns {{
 *   byDay: { day: string, used: number, t: number }[],  days with readings, oldest first (t: a reading that day)
 *   chats: { s: number, used: number }[],     biggest first, only chats with a move
 *   models: { m: string, used: number }[],    biggest first
 *   outside: number,                          moves first seen after 30+ minutes with no Claude Code activity
 *   together: { day: string, chats: number, t: number }[] days on which chats ran at the same time
 * }}
 */
export function weekMoves(readings, cur, now, dayKey) {
  const all = readings.filter((r) => Number.isFinite(r.t)).sort(byTime);
  const list = windowReadings(readings, cur, now);
  const days = new Map();
  const dayTime = new Map();
  const chats = new Map();
  const models = new Map();
  let outside = 0;
  const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);
  for (const r of list) {
    const day = dayKey(new Date(r.t));
    if (!days.has(day)) {
      days.set(day, 0);
      dayTime.set(day, r.t);
    }
  }

  // Did a stretch of quiet come before the first reading of this window? (Any reading, any window.)
  const firstIdx = list.length ? all.indexOf(list[0]) : -1;
  let afterIdle = firstIdx <= 0 || list[0].t - all[firstIdx - 1].t > IDLE_MS;
  let resumed = list[0]?.t ?? 0;
  for (let i = 1; i < list.length; i += 1) {
    const a = list[i - 1];
    const b = list[i];
    if (b.t - a.t > IDLE_MS) {
      afterIdle = true;
      resumed = b.t;
    }
    // Use from the quiet stretch shows in the first answers after it; a move well into the work is the chat's.
    if (afterIdle && b.t - resumed > RESUME_MS) afterIdle = false;
    const rise = b.w - a.w;
    if (!(rise > 0)) continue;
    add(days, dayKey(new Date(b.t)), rise);
    if (afterIdle) {
      // The first move after a quiet stretch: what was used elsewhere meanwhile, plus this answer.
      outside += rise;
      afterIdle = false;
      continue;
    }
    if (b.s) {
      add(chats, b.s, rise);
      add(models, b.m ?? 'other', rise);
    }
  }

  // Two chats at once: readings that go A → B → A within a few minutes.
  const together = new Map();
  for (let i = 1; i + 1 < list.length; i += 1) {
    const [a, b, c] = [list[i - 1], list[i], list[i + 1]];
    if (!a.s || !b.s || a.s === b.s || c.s !== a.s) continue;
    if (b.t - a.t > TOGETHER_MS || c.t - b.t > TOGETHER_MS) continue;
    const day = dayKey(new Date(b.t));
    if (!together.has(day)) together.set(day, new Set());
    together.get(day).add(a.s).add(b.s);
  }

  const sorted = (map, key) => [...map.entries()].filter(([, used]) => used > 0).map(([k, used]) => ({ [key]: k, used: round1(used) })).sort((x, y) => y.used - x.used);
  return {
    byDay: [...days.entries()].map(([day, used]) => ({ day, used: round1(used), t: dayTime.get(day) })).sort((x, y) => (x.day < y.day ? -1 : 1)),
    chats: sorted(chats, 's'),
    models: sorted(models, 'm'),
    outside: round1(outside),
    together: [...together.entries()].map(([day, set]) => ({ day, chats: set.size, t: dayTime.get(day) })).sort((x, y) => (x.day < y.day ? -1 : 1)),
  };
}

/**
 * The weekly % at each reset: the kept results (usage.json "weeks") and what the kept readings show,
 * newest first. The current week is the one whose reset is still ahead.
 * @returns {{ r: number, w: number }[]}
 */
export function weekPeaks(state) {
  const peaks = new Map();
  const note = (r, w) => {
    if (!Number.isFinite(r) || !Number.isFinite(w)) return;
    const key = [...peaks.keys()].find((k) => sameWindow(k, r)) ?? r;
    peaks.set(key, Math.max(peaks.get(key) ?? 0, w));
  };
  for (const week of Array.isArray(state?.weeks) ? state.weeks : []) note(week?.r, week?.w);
  for (const r of Array.isArray(state?.readings) ? state.readings : []) note(r.wr, r.w);
  return [...peaks.entries()].map(([r, w]) => ({ r, w })).sort((a, b) => b.r - a.r).slice(0, KEEP_WEEKS);
}

/** The same list in the shape usage.json keeps (oldest first). */
export function keptWeeks(state) {
  return weekPeaks(state).reverse();
}

/** Yesterday's local day key: the first earlier hour with another key than now's, so DST can't skip it. */
export function yesterdayKey(dayKey, now) {
  const today = dayKey(new Date(now));
  for (let h = 1; h <= 26; h += 1) {
    const key = dayKey(new Date(now - h * HOUR_MS));
    if (key !== today) return key;
  }
  return null;
}

/**
 * Yesterday's share of the week: ClaudeKit's last weekly reading yesterday minus its first, when there
 * were 2+ readings an hour or more apart and no weekly reset between them. A floor of the day's use
 * (what came before the first reading isn't in it). Null when it can't be told.
 */
export function yesterdayMove(readings, now, dayKey) {
  const day = yesterdayKey(dayKey, now);
  const list = readings.filter((r) => Number.isFinite(r.w) && Number.isFinite(r.wr) && dayKey(new Date(r.t)) === day).sort(byTime);
  if (list.length < 2) return null;
  const first = list[0];
  const last = list.at(-1);
  if (last.t - first.t < HOUR_MS) return null;
  if (list.some((r) => !sameWindow(r.wr, first.wr))) return null;
  return round1(Math.max(0, last.w - first.w));
}

/**
 * The "since yesterday" line (Marketing's words, Dec 16).
 * @param {object} ctx
 * @param {object} ctx.cur          the newest reading (weekly % and reset)
 * @param {number|null} ctx.yesterday  yesterdayMove()
 * @param {object|null} ctx.forecast   the status line's weekly forecast for this person (free from 70%, Pro from 20%), or null
 * @param {number} ctx.now
 * @param {object} ctx.f            formatters
 */
export function sinceYesterdayLine({ cur, yesterday, forecast, now, f }) {
  const reset = new Date(cur.wr);
  const resetText = `${f.formatWeekday(reset)} ${f.formatTime(reset)}`;
  const parts = ['ClaudeKit'];
  if (Number.isFinite(yesterday)) parts.push(`yesterday: ${aboutShare(yesterday)} of your week`);
  parts.push(`${Math.round(cur.w)}% used so far`);
  if (Number.isFinite(forecast?.runsOutAt) && forecast.runsOutAt < cur.wr) {
    const at = new Date(forecast.runsOutAt);
    parts.push(`at this pace it runs out ~${f.formatWeekday(at)} ${(f.formatHour ?? f.formatTime)(at)}`);
  } else if (Number.isFinite(forecast?.atReset)) {
    parts.push(`at this pace it lasts to the ${resetText} reset`);
  } else {
    const days = (cur.wr - now) / DAY_MS;
    parts.push(cur.w < 100 && days >= 1 ? `budget ${aboutShare((100 - cur.w) / days)} a day to the ${resetText} reset` : `it resets ${resetText}`);
  }
  return parts.join(' · ');
}

/** The deletion half of the line, when chats are due (Pro and free endings are the caller's). */
export function deletionSentence(count) {
  return `Claude Code deletes ${count} of your ${count === 1 ? 'chat' : 'chats'} within 3 days, and ${count === 1 ? "it isn't" : "they aren't"} backed up.`;
}

/** "1.2M", "450K", "980". */
export function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(Math.round(n));
}

/** "~/code/app" for a folder in the home folder. */
export function shortFolder(cwd, homeDir) {
  if (typeof cwd !== 'string' || !cwd) return null;
  if (homeDir && (cwd === homeDir || cwd.startsWith(`${homeDir}/`) || cwd.startsWith(`${homeDir}\\`))) return `~${cwd.slice(homeDir.length)}`;
  return cwd;
}

/**
 * The lines of `where` (Marketing's words, Dec 16).
 * @param {object} d
 * @param {object} d.cur            newest reading
 * @param {object} d.moves          weekMoves()
 * @param {Map<number, {title: string|null, cwd: string|null, branch: string|null}>} d.info  per chat (shortHash of its id)
 * @param {{ interactive: number, claudeP: number }|null} d.tokens  this week's tokens by kind, from the chat files
 * @param {{ r: number, w: number }[]} d.peaks  weekPeaks()
 * @param {boolean} d.pro
 * @param {string|null} d.homeDir
 * @param {number} d.now
 * @param {object} d.f              formatters (formatWeekday, formatDate, formatTime, dayKey)
 */
export function whereLines({ cur, moves, info, tokens, peaks, pro, homeDir, now, f }) {
  const reset = new Date(cur.wr);
  // A reading from that day names it, in the same time zone as the day keys.
  const dayName = (t) => f.formatWeekday(new Date(t));
  const today = f.dayKey(new Date(now));
  const lines = [`Where your week went · week to ${f.formatWeekday(reset)} ${f.formatDate(reset)}, ${f.formatTime(reset)} · ${Math.round(cur.w)}% used so far`];
  if (moves.byDay.length > 0) {
    lines.push(`By day:  ${moves.byDay.map(({ day, used, t }) => `${dayName(t)} ${plainShare(used)}${day === today ? ' (today)' : ''}`).join(' · ')}`);
  }
  const todayUsed = moves.byDay.find((d) => d.day === today)?.used;
  const daysLeft = (cur.wr - now) / DAY_MS;
  const budget = cur.w < 100 && daysLeft >= 1 ? `your budget is ${aboutShare((100 - cur.w) / daysLeft)} a day to the reset` : null;
  const todayBits = [Number.isFinite(todayUsed) ? `${aboutShare(todayUsed)} of your week` : null, budget].filter(Boolean);
  if (todayBits.length > 0) lines.push(`Today:   ${todayBits.join(' · ')}`);

  const chatName = (s) => {
    const chat = info.get(s);
    const title = chat?.title || 'A chat without a title';
    const folder = shortFolder(chat?.cwd, homeDir);
    return folder ? `${title} · ${folder}` : title;
  };
  const shown = pro ? moves.chats : moves.chats.slice(0, 3);
  if (shown.length > 0) {
    lines.push(pro ? 'Every chat this week:' : 'Top chats in Claude Code this week:');
    shown.forEach((c, i) => lines.push(`  ${i + 1}. ${chatName(c.s)} · ${aboutShare(c.used)}`));
  }
  for (const { chats, t } of moves.together) {
    lines.push(`${chats === 2 ? 'Two chats' : 'Several chats'} ran at the same time on ${dayName(t)}; their split is an estimate.`);
  }

  if (pro) {
    const folders = new Map();
    const branches = new Map();
    for (const c of moves.chats) {
      const chat = info.get(c.s);
      const folder = shortFolder(chat?.cwd, homeDir);
      if (!folder) continue;
      folders.set(folder, (folders.get(folder) ?? 0) + c.used);
      if (chat.branch) {
        const key = `${folder}\u0000${chat.branch}`;
        branches.set(key, (branches.get(key) ?? 0) + c.used);
      }
    }
    const top = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);
    if (folders.size > 0) lines.push(`By folder:  ${top(folders).map(([k, v]) => `${k} ${plainShare(v)}`).join(' · ')}`);
    if (branches.size > 0) {
      const groups = new Map();
      for (const [key, used] of top(branches)) {
        const [folder, branch] = key.split('\u0000');
        if (!groups.has(folder)) groups.set(folder, []);
        groups.get(folder).push(`${branch} ${plainShare(used)}`);
      }
      lines.push(`By branch:  ${[...groups.entries()].map(([folder, list]) => `${list.join(' · ')} (in ${folder})`).join(' · ')}`);
    }
    if (moves.models.length > 0) lines.push(`By model:   ${moves.models.map((m) => `${familyLabel(m.m)} ${aboutShare(m.used)}`).join(' · ')}`);
    if (moves.outside > 0) lines.push(`Outside Claude Code (claude.ai, the apps, other computers): ${aboutShare(moves.outside)}. This is an estimate.`);
    if (peaks.length >= 2) {
      const weeks = peaks.slice(0, 4).map((p) => `to ${f.formatDate(new Date(p.r))} ${Math.round(p.w)}%${p.r > now ? ' so far' : ''}`);
      lines.push(`Last 4 weeks: ${weeks.join(' · ')}`);
    }
  }

  if (tokens && tokens.claudeP > 0) {
    lines.push(`Tokens this week, from the chat files on this computer: interactive ${formatTokens(tokens.interactive)} · claude -p ${formatTokens(tokens.claudeP)}. ClaudeKit can't see claude -p in your limit %, only its tokens.`);
  }
  lines.push("ClaudeKit's estimate from Claude Code's own usage numbers (whole percents). Use outside Claude Code counts toward the same week.");
  return lines;
}

/** Said when there's no weekly reading to work from (Team, Enterprise, an API key, or not yet). */
export const WHERE_NOTHING = 'No weekly usage from Claude Code yet. It passes your limits to ClaudeKit on Claude Pro, Max and Ultra, after the first reply in a session.';

/** A week counted the way the weekly window is: when it began. */
export function windowStart(cur) {
  return Number.isFinite(cur?.wr) ? cur.wr - WEEK_MS : null;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}
