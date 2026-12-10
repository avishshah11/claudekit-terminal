// 0.4: a desktop alert when a limit reaches 70% and again at 90% (free). They fire from the status
// line's own readings, so there's no polling, no login and no network: the alert comes with the
// reply that crossed the line. Once per level per window; a new window (after a reset) starts over.
// The "Claude is back" alert at the reset stays ClaudeKit Pro (notify).

import { sameWindow } from './insights.js';

export const LIMIT_LEVELS = [70, 90];

const WINDOWS = [
  { key: '5h', used: 'h', reset: 'hr' },
  { key: 'week', used: 'w', reset: 'wr' },
];

/**
 * The alerts a reading calls for. `sent` is what was already sent, per window: { '5h': { r, level } }.
 * A jump past both levels sends only the higher one; a window already at 100% sends nothing (the
 * limit itself stopped Claude, and a "90%" alert would be wrong) and counts as sent.
 * @returns {{ due: { key: '5h'|'week', level: 70|90, used: number, reset: number }[], sent: object, changed: boolean }}
 */
export function dueLimitAlerts(reading, sent, now) {
  const next = { ...(sent && typeof sent === 'object' ? sent : {}) };
  const due = [];
  let changed = false;
  for (const win of WINDOWS) {
    const used = reading?.[win.used];
    const reset = reading?.[win.reset];
    if (!Number.isFinite(used) || !Number.isFinite(reset) || reset <= now) continue;
    const level = used >= 90 ? 90 : used >= 70 ? 70 : null;
    if (level === null) continue;
    const prior = next[win.key];
    if (prior && sameWindow(prior.r, reset) && prior.level >= level) continue;
    next[win.key] = { r: reset, level };
    changed = true;
    if (used < 100) due.push({ key: win.key, level, used, reset });
  }
  return { due, sent: next, changed };
}

/**
 * The alert's title and text (Marketing's copy, Dec 10). Reply counts are Pro; free says when the
 * limit resets instead. A run-out time is shown only when there is one.
 * @param {object} alert            one of dueLimitAlerts' `due`
 * @param {object} ctx
 * @param {object} ctx.f            formatters (formatTime, formatWeekday)
 * @param {number|null} [ctx.runsOutAt]   the 5-hour run-out time, if known
 * @param {number|null} [ctx.repliesLeft] Pro: replies left at this pace, if known
 * @param {boolean} [ctx.handoff]   /ck-handoff is installed
 */
export function limitAlertText(alert, { f, runsOutAt = null, repliesLeft = null, handoff = true }) {
  const at = (ms) => f.formatTime(new Date(ms));
  if (alert.key === 'week') {
    const left = Math.max(1, Math.round(100 - alert.used));
    return {
      title: `Claude: ${alert.level}% of your weekly limit used`,
      message: `About ${left}% left until ${f.formatWeekday(new Date(alert.reset))} ${at(alert.reset)}.`,
    };
  }
  const title = `Claude: ${alert.level}% of your 5-hour limit used`;
  if (alert.level === 70) {
    const out = Number.isFinite(runsOutAt) && runsOutAt < alert.reset ? `At your pace you'd run out around ${at(runsOutAt)}. ` : '';
    return { title, message: `${out}It resets at ${at(alert.reset)}.` };
  }
  const first = Number.isFinite(repliesLeft)
    ? `About ${repliesLeft} ${repliesLeft === 1 ? 'reply' : 'replies'} left at your pace.`
    : `It resets at ${at(alert.reset)}.`;
  return { title, message: handoff ? `${first} Type /ck-handoff to save your context.` : first };
}
