// 0.3.3: setup keeps its own copy of ClaudeKit in ~/.claudekit/app, so the status line starts fast
// without npx checking npm on every reply and without a global install. That copy keeps itself up
// to date: once a day, from the status line's background job, it asks npm which versions exist
// and runs the newest suitable one once through npx to refresh the copy (`__refresh`). Nothing
// else is sent. CLAUDEKIT_NO_UPDATE=1 turns it off; `npx claudekit-terminal setup` updates by hand.
// 0.3.4, against a bad release reaching everyone at once (the supply-chain
// worry raised about status lines that run `@latest`): a version is taken only once it has been
// on npm for 3 days (time to catch and pull it), never a pre-release or deprecated one, never a
// new major version, and never past npm's "latest" tag. npx checks the package's integrity.

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appDir, kitDir, updatePath } from './paths.js';

export const PACKAGE_NAME = 'claudekit-terminal';
export const PACKUMENT_URL = `https://registry.npmjs.org/${PACKAGE_NAME}`;
export const UPDATE_EVERY_MS = 20 * 60 * 60 * 1000;
export const MIN_RELEASE_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** The folder this copy of ClaudeKit runs from (it holds bin/, lib/ and package.json). */
export function packageRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

/** The status line's command for the private copy. */
export function appCommand(env) {
  return `node ${JSON.stringify(join(appDir(env), 'bin', 'claudekit-terminal.js'))}`;
}

function sameDir(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/** True when this copy is setup's private copy (the one that updates itself). */
export function runningFromApp(env, root = packageRoot()) {
  return existsSync(appDir(env)) && sameDir(root, appDir(env));
}

/**
 * Copy this package (bin, lib, package.json) into ~/.claudekit/app, swapping the whole folder at
 * once so a status line starting mid-copy never sees half of it.
 */
export function installApp(env, from = packageRoot(), { rename = renameSync, wait = sleepSync } = {}) {
  const target = appDir(env);
  if (sameDir(from, target)) return target;
  mkdirSync(kitDir(env), { recursive: true });
  const staging = `${target}.new-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  for (const part of ['bin', 'lib']) cpSync(join(from, part), join(staging, part), { recursive: true });
  cpSync(join(from, 'package.json'), join(staging, 'package.json'));
  const old = `${target}.old-${process.pid}`;
  const done = () => existsSync(target) && sameVersion(target, from);
  // 0.4.2: setups take turns for the swap (two Claude Code sessions starting at once each run one). One that
  // waited for another finds the same version in place and stops there, instead of moving it aside again.
  const lock = takeLock(`${target}.lock`, wait);
  if (lock.waited && done()) {
    rmSync(staging, { recursive: true, force: true });
    lock.release();
    return target;
  }
  try {
    if (existsSync(target)) rename(target, old);
    rename(staging, target);
  } catch (error) {
    // Another setup (a second Claude Code session starting at the same moment) put the same version there first:
    // that's done, not a failure. 0.4.2: on Windows a rename also fails for a moment while another process (that
    // other setup, between its two renames, or antivirus) has the folder open, so wait up to 2 seconds for the
    // copy to be in place, putting ours there if the place is free.
    for (let i = 0; i < 40 && !done(); i += 1) {
      if (!existsSync(target) && existsSync(staging) && BUSY_CODES.has(error?.code)) {
        try {
          rename(staging, target);
          continue;
        } catch {
          // Still busy.
        }
      }
      wait(50);
    }
    rmSync(staging, { recursive: true, force: true });
    if (!done()) {
      lock.release();
      throw error;
    }
  }
  lock.release();
  rmSync(old, { recursive: true, force: true });
  return target;
}

/**
 * A folder as a lock (mkdir is atomic everywhere). Waits up to 10 s for another setup's swap; one left behind by a
 * setup that died is taken over after 30 s. Without it after the wait, the swap goes ahead (the retries below still
 * guard it): a stuck lock never stops setup.
 */
function takeLock(path, wait) {
  let waited = false;
  for (let i = 0; i < 200; i += 1) {
    try {
      mkdirSync(path);
      return { waited, release: () => rmSync(path, { recursive: true, force: true }) };
    } catch (error) {
      if (error?.code !== 'EEXIST') break;
      let stale = false;
      try {
        stale = Date.now() - statSync(path).mtimeMs > 30_000;
      } catch {
        // Gone already: try again at once.
        continue;
      }
      if (stale) {
        // Left by a setup that died: not a swap to wait for.
        rmSync(path, { recursive: true, force: true });
        continue;
      }
      waited = true;
      wait(50);
    }
  }
  return { waited, release: () => {} };
}

/** Windows' "someone has it open" errors, which pass in a moment. */
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Waits without an event loop (setup and the refresh are synchronous here). */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function sameVersion(a, b) {
  try {
    const version = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
    return version(a) === version(b);
  } catch {
    return false;
  }
}

export function removeApp(env) {
  rmSync(appDir(env), { recursive: true, force: true });
  rmSync(updatePath(env), { force: true });
}

/** -1, 0 or 1 for plain x.y.z versions; anything else counts as not newer. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  if (pa.length !== 3 || pb.length !== 3 || [...pa, ...pb].some((n) => !Number.isInteger(n) || n < 0)) return 0;
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

function readUpdateState(env) {
  try {
    return JSON.parse(readFileSync(updatePath(env), 'utf8'));
  } catch {
    return {};
  }
}

/**
 * The version to update to from npm's package document: the newest plain x.y.z above `current`,
 * in the same major version, at or below the "latest" tag, not deprecated, and published at least
 * MIN_RELEASE_AGE_MS ago. Null when there's none.
 */
export function pickUpdate(doc, current, now) {
  const latest = doc?.['dist-tags']?.latest;
  const versions = doc?.versions && typeof doc.versions === 'object' ? doc.versions : {};
  const times = doc?.time && typeof doc.time === 'object' ? doc.time : {};
  const major = String(current).split('.')[0];
  let best = null;
  for (const [version, meta] of Object.entries(versions)) {
    if (!/^\d+\.\d+\.\d+$/.test(version) || version.split('.')[0] !== major) continue;
    if (compareVersions(version, current) <= 0) continue;
    if (typeof latest === 'string' && compareVersions(version, latest) > 0) continue;
    if (meta?.deprecated) continue;
    const published = Date.parse(times[version] ?? '');
    if (!Number.isFinite(published) || now - published < MIN_RELEASE_AGE_MS) continue;
    if (!best || compareVersions(version, best) > 0) best = version;
  }
  return best;
}

/**
 * Once a day, from the private copy only: ask npm which versions exist and, if one fits
 * (pickUpdate), start it through npx to refresh the copy. Never throws; resolves to the version
 * it started, or null.
 * @param {{ env: object, version: string, fetch: Function, spawn: Function, now: number, root?: string }} opts
 */
export async function checkForUpdate({ env, version, fetch, spawn, now, root = packageRoot() }) {
  try {
    if (env.CLAUDEKIT_NO_UPDATE || !fetch || !runningFromApp(env, root)) return null;
    const state = readUpdateState(env);
    if (typeof state.checkedAt === 'number' && now - state.checkedAt < UPDATE_EVERY_MS) return null;
    writeFileSync(updatePath(env), `${JSON.stringify({ ...state, checkedAt: now })}\n`);
    const response = await fetch(PACKUMENT_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!response?.ok) return null;
    const latest = pickUpdate(await response.json(), version, now);
    if (!latest) return null;
    const child = spawn('npx', ['-y', `${PACKAGE_NAME}@${latest}`, '__refresh'], {
      detached: true,
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
    child?.unref?.();
    writeFileSync(updatePath(env), `${JSON.stringify({ checkedAt: now, started: latest })}\n`);
    return latest;
  } catch {
    return null;
  }
}
