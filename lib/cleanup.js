// Claude Code deletes chats silently (docs: claude-directory "Cleaned up automatically"): a session
// file older than `cleanupPeriodDays` (default 30, minimum 1) goes in a background sweep after a
// session starts. Sessions started or last continued in Claude Desktop or Cowork are kept at any
// age unless `desktopSessionCleanupPeriodDays` is set. This finds the chats due to go in the next
// few days, so ClaudeKit can say so before they're gone (free), with backup (Pro) as the way to keep them.

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';

import { DAY_MS } from './format.js';
import { defaultBackupDir, settingsPath } from './paths.js';
import { listSessions } from './transcripts.js';

function readDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** The retention settings from ~/.claude/settings.json. */
export function retention(env = process.env) {
  try {
    const settings = JSON.parse(readFileSync(settingsPath(env), 'utf8'));
    return { days: readDays(settings?.cleanupPeriodDays) ?? 30, desktopDays: readDays(settings?.desktopSessionCleanupPeriodDays) };
  } catch {
    return { days: 30, desktopDays: null };
  }
}

/** The last "entrypoint" recorded in a transcript (read from its end only). */
export function lastEntrypoint(path) {
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      const matches = [...buf.toString('utf8').matchAll(/"entrypoint":"([^"]{1,40})"/g)];
      return matches.length ? matches.at(-1)[1] : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

const isDesktop = (entrypoint) => typeof entrypoint === 'string' && /desktop|cowork/i.test(entrypoint);

/** Chat ids already copied by `backup` into the default folder, unchanged since. */
function backedUp(env) {
  try {
    const manifest = JSON.parse(readFileSync(join(defaultBackupDir(env), '.claudekit-backup.json'), 'utf8'));
    return manifest?.chats && typeof manifest.chats === 'object' ? manifest.chats : {};
  } catch {
    return {};
  }
}

/**
 * Chats Claude Code will delete within `withinDays`, not already in the backup.
 * @returns {{ count: number, days: number, soonest: number | null }}
 */
export function expiringChats(env = process.env, now = Date.now(), withinDays = 3) {
  const { days, desktopDays } = retention(env);
  const kept = backedUp(env);
  let count = 0;
  let soonest = null;
  for (const file of listSessions(env)) {
    const known = kept[file.id];
    if (known && known.size === file.size && known.mtimeMs === file.mtimeMs && existsSync(join(defaultBackupDir(env), known.file))) continue;
    const quickest = Math.min(days, desktopDays ?? days);
    if (file.mtimeMs + (quickest - withinDays) * DAY_MS > now) continue;
    const desktop = isDesktop(lastEntrypoint(file.path));
    const limit = desktop ? desktopDays : days;
    if (limit === null) continue;
    const goesAt = file.mtimeMs + limit * DAY_MS;
    if (goesAt - now > withinDays * DAY_MS) continue;
    count += 1;
    soonest = soonest === null ? goesAt : Math.min(soonest, goesAt);
  }
  return { count, days, soonest };
}

/** "3 chats will be deleted by Claude Code in the next 3 days. …" '' when none. */
export function expiryLine(found, say, withinDays = 3) {
  if (!found?.count) return '';
  const one = found.count === 1;
  return `${one ? '1 chat' : `${found.count} chats`} will be deleted by Claude Code in the next ${withinDays} days (it keeps ${found.days} days). \`${say} backup\` keeps ${one ? 'it' : 'them'} (Pro), or raise "cleanupPeriodDays" in ~/.claude/settings.json.`;
}
