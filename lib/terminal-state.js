// ~/.claudekit/terminal.json: this terminal's own settings.
//   id               random "ckt_…" id for the anonymous usage counts (never tied to a person)
//   telemetry        false once turned off
//   noticeShown      { telemetry, site, grandfather }: one-time notices already shown (site: the 0.3.1
//                    line that setups may appear on claudekit.app)
//   grandfatherUntil set for people who used ClaudeKit in the terminal before 0.3.0: every
//                    feature stays free for them until then (Terminal Pro, Dec 2026)
//   hints            { command: 'YYYY-MM-DD' }: the last day a "Pro: …" hint was shown for it
//   installId        the id a terminal checkout used, so `pro` can pick up its key later
//   lastDaily        'YYYY-MM-DD' of the status line's last daily count
//   expiring         { at, count }: chats Claude Code deletes within 3 days, checked hourly
//   expiryNote       { day, from }: the day's status-line deletion note (shown for its first hour)
//   expiryWarnedAt   when the deletion warning was last shown (a backup soon after counts it)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { installedPath, kitDir, usagePath } from './paths.js';

/** Existing users keep every feature until the end of this day (UTC). */
export const GRANDFATHER_UNTIL = '2027-01-31T23:59:59.000Z';

const statePath = (env) => join(kitDir(env), 'terminal.json');

export function newTerminalId() {
  return `ckt_${randomBytes(16).toString('hex')}`;
}

function read(env) {
  try {
    const data = JSON.parse(readFileSync(statePath(env), 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * This terminal's state, created on first use. Someone who already had ClaudeKit files from before
 * 0.3.0 (setup done, or usage numbers kept) is an existing user: grandfathered until Jan 31.
 */
export function loadTerminal(env = process.env, now = Date.now()) {
  const existing = read(env);
  if (existing && typeof existing.id === 'string') {
    return { noticeShown: {}, hints: {}, ...existing };
  }
  const existingUser = existsSync(installedPath(env)) || existsSync(usagePath(env));
  const state = {
    id: newTerminalId(),
    created: new Date(now).toISOString(),
    firstVersion: existingUser ? 'before-0.3.0' : null,
    grandfatherUntil: existingUser && now < Date.parse(GRANDFATHER_UNTIL) ? GRANDFATHER_UNTIL : null,
    noticeShown: {},
    hints: {},
  };
  saveTerminal(state, env);
  return state;
}

export function saveTerminal(state, env = process.env) {
  try {
    mkdirSync(kitDir(env), { recursive: true });
    writeFileSync(statePath(env), `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    // Never in the way of a command.
  }
}

export function grandfathered(state, now = Date.now()) {
  return typeof state?.grandfatherUntil === 'string' && Date.parse(state.grandfatherUntil) > now;
}
