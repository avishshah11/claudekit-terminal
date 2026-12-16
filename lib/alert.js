// 0.3.4: "Claude is back" you can walk away from (Pro). When Claude Code stops on a usage limit
// (its StopFailure hook with error "rate_limit"), or when you run `notify`, ClaudeKit arms an
// alert for the moment the limit resets and hands the wait to a small background process, so
// closing the terminal (or Claude Code) doesn't lose it, and weekly resets days away work too.
// The waiter checks the clock every few minutes, so a computer that slept still gets the alert
// soon after it wakes; if the waiter is gone (a restart), the next status line sends it.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import { alertPath, kitDir } from './paths.js';

export const WAITER_STEP_MS = 5 * 60 * 1000;
// Claude's reset times are to the second; a little after, the first prompt goes through.
export const AFTER_RESET_MS = 30_000;

/** What "Claude is back" says (Pro, and the free one when no Pro mention goes with it). */
export const BACK_TITLE = 'Claude is back';
export const BACK_TEXT = 'Your Claude limit has reset. Pick up where you left off.';
const plain = () => ({ title: BACK_TITLE, message: BACK_TEXT });

/**
 * When Claude is back for a reading: the later reset of the windows at 100%. Unless `strict`, at
 * 90% or more too (the last reading can lag the limit). With `limitHit` (Claude Code said a limit
 * stopped it), the busiest window's reset when no window reads that high. Null when none fits.
 */
export function backTime(reading, now, { strict = false, limitHit = false } = {}) {
  if (!reading) return null;
  const windows = [
    { name: '5-hour session', used: reading.h, at: reading.hr },
    { name: 'weekly limit', used: reading.w, at: reading.wr },
  ].filter((w) => typeof w.used === 'number' && typeof w.at === 'number' && w.at > now);
  let hit = windows.filter((w) => w.used >= 100);
  if (hit.length === 0 && !strict) hit = windows.filter((w) => w.used >= 90);
  if (hit.length === 0 && limitHit && windows.length > 0) hit = [windows.reduce((a, b) => (b.used > a.used ? b : a))];
  if (hit.length === 0) return null;
  return { at: Math.max(...hit.map((w) => w.at)) + AFTER_RESET_MS, names: hit.map((w) => w.name) };
}

export function readAlert(env) {
  try {
    const alert = JSON.parse(readFileSync(alertPath(env), 'utf8'));
    return typeof alert?.at === 'number' ? alert : null;
  } catch {
    return null;
  }
}

export function writeAlert(env, alert) {
  mkdirSync(kitDir(env), { recursive: true });
  writeFileSync(alertPath(env), `${JSON.stringify(alert)}\n`);
}

export function clearAlert(env) {
  rmSync(alertPath(env), { force: true });
}

/** Whether the background waiter that owns this alert is still running. */
export function waiterAlive(alert, kill = process.kill.bind(process)) {
  if (!alert || !Number.isInteger(alert.pid) || alert.pid <= 0) return false;
  try {
    kill(alert.pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Arm (or move) the alert and make sure a waiter is running. `startWaiter` starts the detached
 * `__wait` process; it isn't called when one is already waiting (it re-reads the time).
 * @returns {{ at: number, names: string[], started: boolean }}
 */
export function armAlert(env, back, { now, startWaiter, kill }) {
  const current = readAlert(env);
  const alive = waiterAlive(current, kill);
  // 0.5.0: `free` marks a free user's one free "Claude is back".
  writeAlert(env, { at: back.at, names: back.names, armedAt: now, pid: alive ? current.pid : null, ...(back.free ? { free: true } : {}) });
  if (!alive) startWaiter();
  return { ...back, started: !alive };
}

/**
 * The `__wait` process: sleeps in steps until the alert is due, then notifies and clears it.
 * Gone (cancelled) or moved alerts are re-read every step. Resolves to what happened.
 * 0.5.0: `text(alert)` gives the title and message when it fires, or null to send nothing (a free
 * one after alerts were turned off).
 */
export async function waitForAlert({ env, now, sleep, notify, pid = process.pid, text = plain }) {
  const first = readAlert(env);
  if (!first) return 'none';
  writeAlert(env, { ...first, pid });
  for (;;) {
    const alert = readAlert(env);
    if (!alert) return 'cancelled';
    if (alert.pid !== pid) return 'replaced';
    const left = alert.at - now();
    if (left <= 0) {
      clearAlert(env);
      const said = text(alert);
      if (!said) return 'skipped';
      notify(said.title, said.message);
      return 'fired';
    }
    await sleep(Math.min(left, WAITER_STEP_MS));
  }
}

/** The status line's safety net: a due alert whose waiter is gone (say, after a restart) fires now. */
export function fireMissedAlert(env, { now, notify, kill, text = plain }) {
  if (!existsSync(alertPath(env))) return false;
  const alert = readAlert(env);
  if (!alert || alert.at > now || waiterAlive(alert, kill)) return false;
  clearAlert(env);
  const said = text(alert);
  if (!said) return false;
  notify(said.title, said.message);
  return true;
}
