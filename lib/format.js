// Small shared formatters. Pure.

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** Locale-aware short formatters. Defaults to the system locale and time zone. */
export function makeFormatters({ locale, timeZone } = {}) {
  const tz = timeZone ? { timeZone } : {};
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', ...tz });
  const hour = new Intl.DateTimeFormat(locale, { hour: 'numeric', ...tz });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', ...tz });
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...tz });
  const day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...tz });
  // Newer ICU puts a narrow no-break space before AM/PM; use a plain space.
  const clean = (s) => s.replace(/[  ]/g, ' ');
  return {
    formatTime: (d) => clean(time.format(d)),
    /** "4 PM": a weekly forecast to the minute would be false precision (0.4). */
    formatHour: (d) => clean(hour.format(d)),
    formatWeekday: (d) => clean(weekday.format(d)),
    formatDate: (d) => clean(date.format(d)),
    /** YYYY-MM-DD in the chosen time zone, for grouping by day. */
    dayKey: (d) => day.format(d),
  };
}

/** "2h", "39m", "3d". At least 1m. */
export function formatDuration(ms) {
  if (ms >= 2 * DAY_MS) return `${Math.round(ms / DAY_MS)}d`;
  if (ms >= HOUR_MS) return `${Math.round(ms / HOUR_MS)}h`;
  return `${Math.max(1, Math.ceil(ms / 60000))}m`;
}

/** "3%", "<1%" for a small positive share, "0%" for none. */
export function formatShare(pct) {
  if (!Number.isFinite(pct) || pct <= 0) return '0%';
  if (pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

/** A 10-cell bar for a 0-100 percent. */
export function bar(pct, cells = 10) {
  const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
  return '█'.repeat(filled) + '░'.repeat(cells - filled);
}

/** Drop control characters (newlines, escape codes) so text stays on one clean line. */
export function oneLine(text, max = 80) {
  const flat = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
