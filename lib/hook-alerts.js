// 0.4: "Claude finished" and "Claude needs you" desktop alerts in any terminal, Windows included
// (Claude Code itself only notifies in Ghostty, Kitty and iTerm2). Setup adds Claude Code's Stop and
// Notification hooks; they run `alerts --hook` in the background, which decides here whether an
// alert is worth sending:
//   - "finished" only when the reply took a while (30 s by default; `alerts after <seconds>`), so a
//     quick back-and-forth you're watching doesn't ping you, and never while background work or a
//     scheduled wake-up will carry the session on;
//   - "needs you" when Claude asks for a permission or an answer, and when it has waited a minute for
//     you after a reply that didn't already alert you;
//   - nothing in quiet mode or with alerts off.
// It reads the hook's JSON and the end of that chat's transcript (for when the prompt was sent).
// It keeps short numbers (hashes of Claude Code's random ids) and times in ~/.claudekit/alerts.json
// to avoid double alerts. Nothing is sent anywhere.

import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { oneLine } from './format.js';
import { shortHash } from './insights.js';
import { kitDir } from './paths.js';

export const ALERT_MODES = ['on', 'quiet', 'off'];
export const DEFAULT_FINISHED_AFTER_S = 30;
export const NEEDS_YOU_TYPES = new Set([
  'permission_prompt',
  'idle_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog',
  'agent_needs_input',
  'worker_permission_prompt',
]);
const BURST_MS = 20_000;
const KEEP_MS = 24 * 60 * 60 * 1000;
const NO_PROMPT_ID_WINDOW_MS = 10 * 60 * 1000;
const TAIL_BYTES = 512 * 1024;

const recentPath = (env) => join(kitDir(env), 'alerts.json');

// Where Claude Code runs (CLAUDE_CODE_ENTRYPOINT): alerts are for people at a terminal or in VS Code.
// Scripts and the SDK (`claude -p` is "sdk-cli"), GitHub Actions and other apps with their own
// notifications get none. Unset (older versions) counts as a terminal.
export const ALERT_ENTRYPOINTS = ['cli', 'claude-vscode'];

export function attendedEntrypoint(entrypoint) {
  return entrypoint === undefined || entrypoint === '' || ALERT_ENTRYPOINTS.includes(entrypoint);
}

/** The alerts setting from terminal.json: 'on' (default), 'quiet' (no finished/needs-you alerts) or 'off'. */
export function alertMode(terminal) {
  return ALERT_MODES.includes(terminal?.alerts) ? terminal.alerts : 'on';
}

export function finishedAfterMs(terminal) {
  const s = Number(terminal?.alertsAfter);
  return (Number.isFinite(s) && s >= 0 && s <= 3600 ? s : DEFAULT_FINISHED_AFTER_S) * 1000;
}

/** "shop" for /work/shop (or C:\work\shop). */
export function projectName(cwd) {
  const parts = String(cwd ?? '').split(/[\\/]+/).filter(Boolean);
  return oneLine(parts.at(-1) ?? '', 40) || 'Claude Code';
}

/** Read up to the last `bytes` of a file as text (the start may be a partial line). */
export function readTail(path, bytes = TAIL_BYTES) {
  const size = statSync(path).size;
  const start = Math.max(0, size - bytes);
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function isTypedPrompt(entry) {
  if (entry?.type !== 'user' || entry.isMeta || entry.toolUseResult) return false;
  const content = entry.message?.content;
  if (typeof content === 'string') return !content.startsWith('<local-command') && !content.startsWith('<command-');
  return Array.isArray(content) && content.some((c) => c?.type === 'text') && !content.some((c) => c?.type === 'tool_result');
}

/** When the last prompt you typed in this chat was sent (epoch ms), or null if it can't be told. */
export function lastPromptAt(transcriptPath, read = readTail) {
  try {
    if (typeof transcriptPath !== 'string' || !transcriptPath.endsWith('.jsonl')) return null;
    const lines = read(transcriptPath).split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line.startsWith('{')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (isTypedPrompt(entry)) {
        const at = Date.parse(entry.timestamp ?? '');
        return Number.isFinite(at) ? at : null;
      }
    }
  } catch {
    // Unknown: the caller treats it as a long reply.
  }
  return null;
}

export function loadRecent(env) {
  try {
    const data = JSON.parse(readFileSync(recentPath(env), 'utf8'));
    return Array.isArray(data?.recent) ? data.recent.filter((r) => r && Number.isFinite(r.at)) : [];
  } catch {
    return [];
  }
}

export function saveRecent(env, recent) {
  try {
    mkdirSync(kitDir(env), { recursive: true });
    writeFileSync(recentPath(env), JSON.stringify({ v: 1, recent }));
  } catch {
    // A double alert at worst.
  }
}

/**
 * Whether this hook call should alert, and with what words.
 * @param {object} input    the hook's JSON (hook_event_name, session_id, prompt_id, cwd, notification_type, ...)
 * @param {object} ctx
 * @param {string} ctx.mode          alertMode()
 * @param {number} ctx.afterMs       finishedAfterMs()
 * @param {number} ctx.now
 * @param {number|null} ctx.promptAt lastPromptAt() for the chat
 * @param {object[]} ctx.recent      loadRecent()
 * @param {string} [ctx.entrypoint]  CLAUDE_CODE_ENTRYPOINT
 * @returns {{ kind: 'finished'|'needs_you'|null, why: string, title?: string, message?: string, recent: object[] }}
 */
export function hookAlert(input, { mode, afterMs, now, promptAt, recent = [], entrypoint }) {
  const kept = recent.filter((r) => now - r.at < KEEP_MS);
  const none = (why) => ({ kind: null, why, recent: kept });
  if (!input || typeof input !== 'object') return none('no_input');
  if (mode !== 'on') return none(mode);
  if (!attendedEntrypoint(entrypoint)) return none('unattended');
  if (input.agent_id) return none('subagent');
  const s = shortHash(input.session_id);
  const p = shortHash(input.prompt_id);
  const project = projectName(input.cwd);
  const remember = (kind) => [...kept, { s, p, at: now, kind }].slice(-50);
  const event = input.hook_event_name;

  if (event === 'Stop') {
    if (input.stop_hook_active) return none('stop_hook_active');
    if (Array.isArray(input.background_tasks) && input.background_tasks.length > 0) return none('background');
    if (Array.isArray(input.session_crons) && input.session_crons.length > 0) return none('scheduled');
    if (Number.isFinite(promptAt) && now - promptAt < afterMs) return none('quick');
    return { kind: 'finished', why: 'finished', title: 'Claude finished', message: `${project}: your reply is ready.`, recent: remember('finished') };
  }

  if (event === 'Notification') {
    const type = typeof input.notification_type === 'string' ? input.notification_type : '';
    const needs = type ? NEEDS_YOU_TYPES.has(type) : /permission|waiting for your|needs your/i.test(String(input.message ?? ''));
    if (!needs) return none('other_notification');
    const mine = kept.filter((r) => r.s === s);
    if (type === 'idle_prompt') {
      // Waiting a minute after a reply: only if this prompt hasn't alerted already.
      const already = p ? mine.some((r) => r.p === p) : mine.some((r) => now - r.at < NO_PROMPT_ID_WINDOW_MS);
      if (already) return none('already_alerted');
    } else if (mine.some((r) => r.kind === 'needs_you' && now - r.at < BURST_MS)) {
      return none('burst');
    }
    return { kind: 'needs_you', why: type || 'needs_you', title: 'Claude needs you', message: `${project}: Claude is waiting for your answer.`, recent: remember('needs_you') };
  }
  return none('other_event');
}
