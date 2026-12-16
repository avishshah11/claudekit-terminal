// 0.3.3: setup through npx keeps its own copy in ~/.claudekit/app (fast status line, no global
// install), and that copy updates itself once a day from npm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run } from '../lib/cli.js';
import { VERSION } from '../lib/docs.js';
import { appCommand, checkForUpdate, compareVersions, installApp, pickUpdate, runningFromApp } from '../lib/update.js';
import { fakeIo, freeHome, tempHome } from './helpers.js';

const NPX = { run: 'npx -y claudekit-terminal', say: 'npx claudekit-terminal' };
const settings = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const appDir = (env) => join(env.CLAUDEKIT_HOME, 'app');

test('setup through npx keeps its own copy and points the status line and commands at it', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env);
  f.io.self = NPX;
  assert.equal(await run(['setup'], f.io), 0);
  const command = `node ${JSON.stringify(join(appDir(env), 'bin', 'claudekit-terminal.js'))}`;
  assert.equal(settings(env).statusLine.command, `${command} statusline`);
  assert.equal(command, appCommand(env));
  for (const part of ['bin/claudekit-terminal.js', 'lib/cli.js', 'lib/packs.json', 'package.json']) assert.ok(existsSync(join(appDir(env), part)), part);
  assert.equal(JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'installed.json'), 'utf8')).app, true);
  // The copy runs on its own.
  assert.equal(execFileSync(process.execPath, [join(appDir(env), 'bin', 'claudekit-terminal.js'), '--version'], { encoding: 'utf8' }).trim(), VERSION);
  // No extra step: no global install tip; a preview of the line instead.
  const text = f.text();
  assert.doesNotMatch(text, /npm install -g/);
  assert.match(text, /Updates itself once a day \(off: CLAUDEKIT_NO_UPDATE=1\)/);
  assert.match(text, /\nOpen Claude Code and send one message: on Claude Pro, Max or Ultra, your limits appear at the bottom\.$/);
  // What people type stays npx.
  assert.match(text, /Undo it all: npx claudekit-terminal remove/);
  assert.match(text, /Next: npx claudekit-terminal usage · npx claudekit-terminal search <words> · npx claudekit-terminal docs/);

  // Setup again (an update by hand) swaps the copy in place.
  writeFileSync(join(appDir(env), 'stale.txt'), 'old');
  assert.equal(await run(['setup'], f.io), 0);
  assert.equal(existsSync(join(appDir(env), 'stale.txt')), false);

  // remove takes the copy out too.
  assert.equal(await run(['remove'], f.io), 0);
  assert.equal(existsSync(appDir(env)), false);
  assert.equal(settings(env).statusLine, undefined);
});

test('an installed command, or --command, keeps its own command and no copy', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env);
  assert.equal(await run(['setup'], f.io), 0);
  assert.equal(settings(env).statusLine.command, 'claudekit-terminal statusline');
  assert.equal(existsSync(appDir(env)), false);
  assert.doesNotMatch(f.text(), /Updates itself/);
  f.io.self = NPX;
  assert.equal(await run(['setup', '--command', 'my-ck'], f.io), 0);
  assert.equal(settings(env).statusLine.command, 'my-ck statusline');
  assert.equal(existsSync(appDir(env)), false);
});

test('the daily update check: only for the copy, once a day, only versions 3+ days on npm, and it can be turned off', async () => {
  const { env } = tempHome();
  const root = installApp(env);
  assert.equal(runningFromApp(env, root), true);
  assert.equal(runningFromApp(env), false);
  const spawned = [];
  const spawn = (cmd, args, opts) => (spawned.push({ cmd, args, opts }), { unref() {} });
  const calls = [];
  const now = Date.UTC(2026, 11, 9, 9);
  const day = 86_400_000;
  const doc = (latest, ages) => ({
    'dist-tags': { latest },
    versions: Object.fromEntries(Object.keys(ages).map((v) => [v, {}])),
    time: Object.fromEntries(Object.entries(ages).map(([v, days]) => [v, new Date(now - days * day).toISOString()])),
  });
  const npm = (body) => async (url) => (calls.push(url), { ok: true, json: async () => body });

  // Not the copy (npx, a global install, source): never.
  assert.equal(await checkForUpdate({ env, version: '0.3.3', fetch: npm(doc('0.3.9', { '0.3.9': 5 })), spawn, now }), null);
  assert.deepEqual(calls, []);

  // The copy, with a version that's been on npm 5 days: starts it through npx to refresh, detached.
  assert.equal(await checkForUpdate({ env, version: '0.3.3', fetch: npm(doc('0.3.9', { '0.3.9': 5 })), spawn, now, root }), '0.3.9');
  assert.deepEqual(calls, ['https://registry.npmjs.org/claudekit-terminal']);
  assert.deepEqual(spawned.map((s) => [s.cmd, ...s.args]), [['npx', '-y', 'claudekit-terminal@0.3.9', '__refresh']]);
  assert.equal(spawned[0].opts.detached, true);

  // Not again the same day.
  assert.equal(await checkForUpdate({ env, version: '0.3.3', fetch: npm(doc('0.4.0', { '0.4.0': 9 })), spawn, now: now + 3_600_000, root }), null);
  // The next day, only a 1-day-old version: wait for it.
  assert.equal(await checkForUpdate({ env, version: '0.3.9', fetch: npm(doc('0.3.10', { '0.3.10': 1 })), spawn, now: now + day, root }), null);
  assert.equal(spawned.length, 1);
  // Turned off.
  assert.equal(await checkForUpdate({ env: { ...env, CLAUDEKIT_NO_UPDATE: '1' }, version: '0.3.3', fetch: npm(doc('9.9.9', { '9.9.9': 30 })), spawn, now: now + 3 * day, root }), null);
  assert.equal(spawned.length, 1);
  // npm down: nothing breaks.
  const down = async () => { throw new Error('offline'); };
  assert.equal(await checkForUpdate({ env, version: '0.3.3', fetch: down, spawn, now: now + 5 * day, root }), null);

  assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
  assert.equal(compareVersions('0.3.3', '0.3.3'), 0);
  assert.equal(compareVersions('1.0.0-beta', '0.9.0'), 0);
});

test('pickUpdate: the newest version 3+ days old, same major, not past latest, not deprecated or a pre-release', () => {
  const now = Date.UTC(2026, 11, 20);
  const day = 86_400_000;
  const at = (days) => new Date(now - days * day).toISOString();
  const doc = {
    'dist-tags': { latest: '0.3.7' },
    versions: { '0.3.4': {}, '0.3.5': {}, '0.3.6': { deprecated: 'broken' }, '0.3.7': {}, '0.3.8': {}, '0.4.0-beta.1': {}, '1.0.0': {} },
    time: { '0.3.4': at(10), '0.3.5': at(6), '0.3.6': at(5), '0.3.7': at(2), '0.3.8': at(9), '0.4.0-beta.1': at(9), '1.0.0': at(20) },
  };
  // 0.3.7 is too new, 0.3.6 deprecated, 0.3.8 past latest, the beta and 1.0.0 skipped: 0.3.5.
  assert.equal(pickUpdate(doc, '0.3.4', now), '0.3.5');
  assert.equal(pickUpdate(doc, '0.3.5', now), null);
  assert.equal(pickUpdate(doc, '0.3.5', now + 2 * day), '0.3.7');
  assert.equal(pickUpdate({}, '0.3.4', now), null);
});

test('__refresh (run by the newer version) replaces the copy and rewrites the commands it added', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env);
  f.io.self = NPX;
  assert.equal(await run(['setup', '--packs', 'developers,agents'], f.io), 0);
  const skill = join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-handoff', 'SKILL.md');
  writeFileSync(skill, 'stale');
  writeFileSync(join(appDir(env), 'stale.txt'), 'old');
  const before = settings(env);

  const quiet = fakeIo(env);
  assert.equal(await run(['__refresh'], quiet.io), 0);
  assert.equal(quiet.text(), '');
  assert.notEqual(readFileSync(skill, 'utf8'), 'stale');
  assert.equal(existsSync(join(appDir(env), 'stale.txt')), false);
  assert.deepEqual(settings(env), before);
  const installed = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'installed.json'), 'utf8'));
  assert.ok(Object.values(installed.skills).some((s) => s.pack === 'agents'));

  // Without setup's copy (an installed command), it does nothing.
  const other = tempHome();
  mkdirSync(other.env.CLAUDEKIT_HOME, { recursive: true });
  assert.equal(await run(['__refresh'], fakeIo(other.env).io), 0);
  assert.equal(existsSync(appDir(other.env)), false);
});

test('a rename that fails for a moment (Windows: the folder is open elsewhere) is tried again; one that keeps failing is an error', () => {
  const { env } = tempHome();
  let fails = 2;
  const flaky = (a, b) => {
    if (b === appDir(env) && fails > 0) {
      fails -= 1;
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    }
    return renameSync(a, b);
  };
  const waits = [];
  installApp(env, undefined, { rename: flaky, wait: (ms) => waits.push(ms) });
  assert.ok(existsSync(join(appDir(env), 'package.json')));
  assert.equal(fails, 0);
  assert.ok(waits.length >= 1);
  assert.deepEqual(readdirSync(env.CLAUDEKIT_HOME).filter((n) => n.startsWith('app.')), [], 'no staging or old folders left');

  const stuck = tempHome().env;
  const never = (a, b) => {
    if (b === appDir(stuck)) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    return renameSync(a, b);
  };
  assert.throws(() => installApp(stuck, undefined, { rename: never, wait: () => {} }), { code: 'EPERM' });
  assert.deepEqual(readdirSync(stuck.CLAUDEKIT_HOME).filter((n) => n.startsWith('app.new')), [], 'staging cleaned up');
  assert.equal(existsSync(join(stuck.CLAUDEKIT_HOME, 'app.lock')), false, 'the lock is let go after a failure too');
});

test('a setup that waited for another one\'s swap leaves the same version in place; a lock left by a dead setup is taken over', () => {
  const { env } = tempHome();
  installApp(env);
  writeFileSync(join(appDir(env), 'mine.txt'), 'x');
  // Another setup is mid-swap: it lets go after a few waits, having put the same version there.
  const lock = join(env.CLAUDEKIT_HOME, 'app.lock');
  mkdirSync(lock);
  let waits = 0;
  installApp(env, undefined, { wait: () => { waits += 1; if (waits === 3) rmSync(lock, { recursive: true, force: true }); } });
  assert.equal(waits, 3);
  assert.ok(existsSync(join(appDir(env), 'mine.txt')), 'not moved aside again');
  assert.deepEqual(readdirSync(env.CLAUDEKIT_HOME).filter((n) => n.startsWith('app.')), []);
  // A lock from a setup that died 31 s ago: taken over, and the copy is swapped as usual.
  mkdirSync(lock);
  const then = new Date(Date.now() - 31_000);
  utimesSync(lock, then, then);
  installApp(env, undefined, { wait: () => {} });
  assert.equal(existsSync(join(appDir(env), 'mine.txt')), false);
  assert.equal(existsSync(lock), false);
});

test('two setups installing the same version at once (two Claude Code sessions starting): every one succeeds', async () => {
  const { spawn } = await import('node:child_process');
  const { env } = tempHome();
  const lib = new URL('../lib/update.js', import.meta.url).href;
  const once = () => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import { installApp } from ${JSON.stringify(lib)}; installApp(${JSON.stringify(env)});`], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => resolve({ code, err }));
  });
  for (let round = 0; round < 4; round += 1) {
    const results = await Promise.all(Array.from({ length: 6 }, once));
    for (const r of results) assert.equal(r.code, 0, r.err);
  }
  assert.ok(existsSync(join(appDir(env), 'package.json')));
});
