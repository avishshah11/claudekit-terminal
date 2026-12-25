// 0.5.1 access fixes (Dec 23 2026 audit): a Pro key renews wherever Pro is read, not only on Pro-only
// commands; `backup --auto off` keeps the other hooks; a free trial's key no longer hides the checkout;
// terminal.json is swapped in whole with a kept copy; the forecast thresholds read the % the line shows;
// and exact boundaries for the 7 days, the forecast, the second "Claude is back", key expiry, a bad key
// and no network. Every test uses a temp home and a fake network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run, statusLineFor } from '../lib/cli.js';
import { readAlert } from '../lib/alert.js';
import { shortHash } from '../lib/insights.js';
import { checkKey, useLicensePublicKeyForTests } from '../lib/license.js';
import { backgroundRenewalDue, renewKey } from '../lib/pro.js';
import { removeOurHooksFor } from '../lib/settings.js';
import { emptyState, saveState } from '../lib/state.js';
import { loadTerminal, saveTerminal } from '../lib/terminal-state.js';
import { T0, fakeIo, freeHome, markSetUp, tempHome, writeChat } from './helpers.js';

const NOW = T0 + 3_600_000; // Thu Dec 3 2026, 11:00 UTC
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WR = Date.UTC(2026, 11, 5, 9, 0); // the week resets Sat Dec 5, 9:00 AM UTC
const iso = (ms) => new Date(ms).toISOString();

const pair = generateKeyPairSync('ed25519');
useLicensePublicKeyForTests(pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
const stranger = generateKeyPairSync('ed25519');

function makeKey({ exp = iso(NOW + 30 * DAY), trial = false, kid = 'a'.repeat(32) } = {}, privateKey = pair.privateKey) {
  const body = `ckp1.${Buffer.from(JSON.stringify({ v: 1, kid, plan: 'pro', trial, exp, iat: iso(NOW) })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

const kit = (env, ...parts) => join(env.CLAUDEKIT_HOME, ...parts);
function writeKey(env, key) {
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(kit(env, 'license.json'), JSON.stringify({ key }));
}
const savedKey = (env) => JSON.parse(readFileSync(kit(env, 'license.json'), 'utf8')).key;
const terminalOf = (env) => JSON.parse(readFileSync(kit(env, 'terminal.json'), 'utf8'));
const events = (env) => (existsSync(kit(env, 'events.json')) ? JSON.parse(readFileSync(kit(env, 'events.json'), 'utf8')) : []).filter((e) => e.e !== 'command').map((e) => `${e.e}:${e.d ?? ''}`);
const refreshCalls = (f) => f.fetched.filter((x) => x.url.endsWith('/v1/terminal/refresh')).length;
const offline = async () => {
  throw new Error('offline');
};

/** A status line input: the 5-hour and weekly limits, either left out. */
const lineInput = ({ h = null, hr = NOW + 3 * HOUR, w = null } = {}) => JSON.stringify({
  session_id: 'abc',
  model: { display_name: 'Opus 5.5' },
  rate_limits: {
    ...(h === null ? {} : { five_hour: { used_percentage: h, resets_at: hr / 1000 } }),
    ...(w === null ? {} : { seven_day: { used_percentage: w, resets_at: WR / 1000 } }),
  },
});
const lineIo = (env, now = NOW) => {
  const io = fakeIo(env, { now }).io;
  io.quietNotify = () => {};
  return io;
};

// ---------------------------------------------------------------- renewal

test('backgroundRenewalDue: only near or after the end, spaced out, never for a bad key, and not forever', () => {
  const { env } = tempHome();
  const due = (exp, triedAgo) => {
    writeKey(env, makeKey({ exp: iso(exp) }));
    return backgroundRenewalDue(env, triedAgo === null ? null : iso(NOW - triedAgo), NOW);
  };
  assert.equal(due(NOW + 6 * DAY, null), false, 'more than 5 days left');
  assert.equal(due(NOW + 4 * DAY, null), true, 'last 5 days, never tried');
  assert.equal(due(NOW + 4 * DAY, 5 * HOUR), false);
  assert.equal(due(NOW + 4 * DAY, 7 * HOUR), true, 'every 6 hours before the end');
  assert.equal(due(NOW - HOUR, 14 * MIN), false);
  assert.equal(due(NOW - HOUR, 16 * MIN), true, 'every 15 minutes just after the end');
  assert.equal(due(NOW - DAY, 59 * MIN), false);
  assert.equal(due(NOW - DAY, 61 * MIN), true, 'hourly to 3 days');
  assert.equal(due(NOW - 5 * DAY, 23 * HOUR), false);
  assert.equal(due(NOW - 5 * DAY, 25 * HOUR), true, 'daily to 30 days');
  assert.equal(due(NOW - 31 * DAY, null), false, 'not after 30 days');
  writeKey(env, makeKey({ exp: iso(NOW - HOUR) }, stranger.privateKey));
  assert.equal(backgroundRenewalDue(env, null, NOW), false, 'someone else\'s signature');
  rmSync(kit(env, 'license.json'));
  assert.equal(backgroundRenewalDue(env, null, NOW), false, 'no key');
});

test('renewKey: renewed, ended (no new key), offline (no answer, 429 or 5xx); the saved key stays unless a valid one arrives', async () => {
  const { env } = tempHome();
  const ended = makeKey({ exp: iso(NOW - HOUR) });
  const fresh = makeKey({ exp: iso(NOW + 365 * DAY) });
  const answer = (status, body) => async () => ({ status, json: async () => body });
  writeKey(env, ended);
  assert.equal(await renewKey(env, offline, NOW), 'offline');
  assert.equal(await renewKey(env, answer(503, {}), NOW), 'offline');
  assert.equal(await renewKey(env, answer(429, {}), NOW), 'offline');
  assert.equal(await renewKey(env, answer(404, { ok: false }), NOW), 'ended');
  // The server's answer before a renewal charge is recorded: the same, already ended key.
  assert.equal(await renewKey(env, answer(200, { ok: true, key: ended }), NOW), 'ended');
  assert.equal(savedKey(env), ended, 'kept through every failure');
  assert.equal(await renewKey(env, answer(200, { ok: true, key: makeKey({}, stranger.privateKey) }), NOW), 'ended', 'a key that doesn\'t check out is never saved');
  assert.equal(savedKey(env), ended);
  assert.equal(await renewKey(env, answer(200, { ok: true, key: fresh }), NOW), 'renewed');
  assert.equal(savedKey(env), fresh);
  assert.equal(await renewKey(env, answer(200, { ok: true, key: fresh }), NOW), 'not-due', 'a year left');
  assert.deepEqual(readdirSync(env.CLAUDEKIT_HOME).filter((name) => name.endsWith('.tmp')), [], 'no temporary files left');
});

test('the status line renews an ended key in the background (spaced out), then shows Pro', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeKey(env, makeKey({ exp: iso(NOW - HOUR) }));
  let started = 0;
  const io = (min) => {
    const x = lineIo(env, NOW + min * MIN);
    x.renewInBackground = () => (started += 1);
    return x;
  };
  const input = lineInput({ w: 40 });
  const before = statusLineFor(input, ['--no-color'], io(0));
  assert.equal(started, 1);
  assert.equal(terminalOf(env).keyRenewTriedAt, iso(NOW));
  assert.doesNotMatch(before, /at reset/, 'an ended key is free until it renews (no paid access from an error)');
  statusLineFor(input, ['--no-color'], io(5));
  assert.equal(started, 1, 'not again within 15 minutes');
  statusLineFor(input, ['--no-color'], io(16));
  assert.equal(started, 2);
  // The background job (what renewInBackground starts).
  const job = fakeIo(env, { now: NOW + 16 * MIN, routes: { '/v1/terminal/refresh': { ok: true, key: makeKey({ exp: iso(NOW + 365 * DAY) }) } } });
  assert.equal(await run(['__renew'], job.io), 0);
  assert.equal(job.out.length + job.err.length, 0, 'quiet');
  assert.ok(checkKey(savedKey(env), NOW).ok);
  const after = statusLineFor(input, ['--no-color'], io(17));
  assert.match(after, /week 40% · Sat 9:00 AM · .*~\d+% at reset/, 'Pro: the weekly forecast from 20%');
  assert.equal(started, 2, 'a year left: nothing to renew');
});

test('the status line never tries to renew without a key, with a good key far from its end, or with a bad key', () => {
  for (const [name, setUp] of [
    ['no key', () => {}],
    ['a year left', (env) => writeKey(env, makeKey({ exp: iso(NOW + 365 * DAY) }))],
    ['someone else\'s key', (env) => writeKey(env, makeKey({ exp: iso(NOW - HOUR) }, stranger.privateKey))],
  ]) {
    const { env } = tempHome();
    freeHome(env);
    setUp(env);
    const io = lineIo(env);
    io.renewInBackground = () => assert.fail(`${name}: no renewal`);
    statusLineFor(lineInput({ w: 40 }), ['--no-color'], io);
  }
});

function limitHome({ key = null, h = 100, hr = NOW + 2 * HOUR, t = NOW - MIN } = {}) {
  const home = tempHome();
  freeHome(home.env);
  markSetUp(home.env);
  if (key) writeKey(home.env, key);
  saveState({ ...emptyState(), readings: [{ t, s: shortHash('s1'), p: 1, m: 'opus', h, hr, w: 40, wr: WR }] }, home.env);
  return home;
}
const stopFailure = JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit' });

test('"Claude is back" hook: a payer whose key just ended is renewed and gets the Pro alert, not their free one', async () => {
  const { env } = limitHome({ key: makeKey({ exp: iso(NOW - HOUR) }) });
  const h = fakeIo(env, { stdin: stopFailure, routes: { '/v1/terminal/refresh': { ok: true, key: makeKey({ exp: iso(NOW + 365 * DAY) }) } } });
  let started = 0;
  h.io.startWaiter = () => (started += 1);
  assert.equal(await run(['notify', '--hook'], h.io), 0);
  assert.equal(refreshCalls(h), 1);
  assert.equal(started, 1);
  assert.equal(readAlert(env).free, undefined, 'the Pro alert');
  assert.equal(terminalOf(env).freeBack, undefined, 'the free one is still unused');
  assert.ok(events(env).includes('alert:armed'));

  // The Pro really ended (no new key): the free path, as for anyone on Free.
  const lapsed = limitHome({ key: makeKey({ exp: iso(NOW - HOUR) }) });
  const l = fakeIo(lapsed.env, { stdin: stopFailure });
  l.io.startWaiter = () => {};
  await run(['notify', '--hook'], l.io);
  assert.equal(readAlert(lapsed.env).free, true);
  assert.ok(terminalOf(lapsed.env).freeBack);
});

test('usage, license and pro renew an ended key first: a payer sees Pro and is never sent to a second checkout', async () => {
  const fresh = makeKey({ exp: iso(Date.UTC(2027, 11, 3)) });
  const home = () => {
    const h = limitHome({ key: makeKey({ exp: iso(NOW - HOUR) }), h: 40 });
    return h.env;
  };
  const routes = { '/v1/terminal/refresh': { ok: true, key: fresh } };

  let env = home();
  let f = fakeIo(env, { now: NOW, routes });
  assert.equal(await run(['license'], f.io), 0);
  assert.equal(f.text(), 'ClaudeKit Pro is on until Dec 3, 2027.');

  env = home();
  f = fakeIo(env, { now: NOW, routes });
  assert.equal(await run(['pro'], f.io), 0);
  assert.equal(f.text(), 'ClaudeKit Pro is on in this terminal until Dec 3, 2027.');
  assert.ok(!f.fetched.some((x) => x.url.includes('/v1/billing/checkout')) && f.opened.length === 0);

  env = home();
  f = fakeIo(env, { now: NOW, routes });
  assert.equal(await run(['usage'], f.io), 0);
  assert.match(f.text(), /Week\s+40%.*\n\s+.*At this pace: ~\d+% at the reset/, 'Pro: the weekly forecast from 20%');
  assert.ok(checkKey(savedKey(env), NOW).ok);
});

test('no network: an ended key stays on disk, nothing paid is assumed, and pro says why instead of opening a checkout', async () => {
  const ended = makeKey({ exp: iso(NOW - HOUR) });
  const { env } = limitHome({ key: ended, h: 40 });
  let f = fakeIo(env, { now: NOW });
  f.io.fetch = offline;
  assert.equal(await run(['license'], f.io), 0);
  assert.equal(f.text(), 'Your Pro key ended on Dec 3, 2026 and ClaudeKit couldn\'t be reached to renew it. If your Pro is still on, it renews by itself when you\'re back online.');
  f = fakeIo(env, { now: NOW });
  f.io.fetch = offline;
  assert.equal(await run(['pro'], f.io), 1);
  assert.match(f.text(), /couldn't be reached to renew it.*check with: claudekit-terminal license$/);
  assert.doesNotMatch(f.text(), /billing\/checkout/);
  f = fakeIo(env, { now: NOW });
  f.io.fetch = offline;
  assert.equal(await run(['backup'], f.io), 4, 'Pro-only commands stay closed');
  assert.match(f.text(), /Your Pro key ended on Dec 3, 2026/);
  assert.equal(savedKey(env), ended);

  // The Pro really ended (ClaudeKit answered, no new key): the checkout, and the key is still kept.
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['license'], f.io), 0);
  assert.match(f.text(), /^Your Pro key ended on Dec 3, 2026\. Copy a new one from the ClaudeKit popup, or: claudekit-terminal pro$/);
  f = fakeIo(env, { now: NOW, stdin: '' });
  f.io.stdinIsTTY = false;
  assert.equal(await run(['pro'], f.io), 0);
  assert.match(f.text(), /billing\/checkout\?period=yearly/);
  assert.equal(savedKey(env), ended);
});

// ---------------------------------------------------------------- trial keys and pro

test('pro during a free trial: says when the trial ends and still offers the checkout; only a paid key ends the wait', async () => {
  const trialKey = makeKey({ exp: iso(NOW + 3 * DAY), trial: true });
  const paidKey = makeKey({ exp: iso(NOW + 365 * DAY), trial: false });
  let { env } = limitHome({ key: trialKey, h: 40 });
  let f = fakeIo(env, { now: NOW, stdin: '' });
  f.io.stdinIsTTY = false;
  assert.equal(await run(['pro', 'monthly'], f.io), 0);
  assert.match(f.text(), /^Your free trial of ClaudeKit Pro is on until Dec 6, 2026\. To keep Pro after it:/);
  assert.match(f.text(), /\/v1\/billing\/checkout\?period=monthly&installId=ckx_[0-9a-f]{32}&source=terminal/);

  // At a terminal: the browser opens; the trial's own key comes back at first, the paid one after.
  ({ env } = limitHome({ key: trialKey, h: 40 }));
  let polls = 0;
  f = fakeIo(env, { now: NOW, routes: { '/v1/terminal/key': () => ((polls += 1) < 3 ? { ok: true, key: trialKey } : { ok: true, key: paidKey }) } });
  assert.equal(await run(['pro'], f.io), 0);
  assert.equal(f.opened.length, 1);
  assert.equal(polls, 3);
  assert.equal(savedKey(env), paidKey);
  assert.match(f.text(), /ClaudeKit Pro is on in this terminal until Dec 3, 2027\. Thank you!$/);

  // `pro check` (the word) checks: no payment yet means the trial key stays.
  ({ env } = limitHome({ key: trialKey, h: 40 }));
  f = fakeIo(env, { now: NOW, routes: { '/v1/terminal/key': { ok: true, key: trialKey } } });
  assert.equal(await run(['pro', 'check'], f.io), 1);
  assert.match(f.text(), /No Pro for this terminal's checkout yet/);
  assert.equal(savedKey(env), trialKey);

  // A paid key: nothing to buy; `pro check` still asks.
  ({ env } = limitHome({ key: paidKey, h: 40 }));
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['pro'], f.io), 0);
  assert.equal(f.text(), 'ClaudeKit Pro is on in this terminal until Dec 3, 2027.');
  f = fakeIo(env, { now: NOW, routes: { '/v1/terminal/key': { ok: true, key: paidKey } } });
  assert.equal(await run(['pro', 'check'], f.io), 0);
  assert.ok(f.fetched.some((x) => x.url.includes('/v1/terminal/key')));
});

test('an expired trial key: Pro-only commands say it ended and count it; nothing made during the trial is deleted', async () => {
  const { env } = limitHome({ key: makeKey({ exp: iso(NOW - DAY), trial: true }), h: 40 });
  let f = fakeIo(env, { now: NOW });
  await run(['pin', 'Use pnpm, not npm'], f.io);
  mkdirSync(join(env.HOME, 'kept-backup'), { recursive: true });
  writeFileSync(join(env.HOME, 'kept-backup', 'chat.md'), '# A chat\n');
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['backup'], f.io), 4);
  assert.match(f.text(), /^Chat backups are part of ClaudeKit Pro.*\nYour Pro key ended on Dec 2, 2026\./);
  assert.ok(events(env).includes('key_expired:trial'));
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['pins'], f.io), 0);
  assert.match(f.text(), /Use pnpm, not npm/);
  assert.ok(existsSync(join(env.HOME, 'kept-backup', 'chat.md')));
  assert.ok(existsSync(kit(env, 'license.json')), 'the ended key is kept (a renewal may still come)');
});

test('a key that doesn\'t check out (someone else\'s signature, or a changed license.json): Free, the plain gate, no renewal', async () => {
  const { env } = limitHome({ key: makeKey({}, stranger.privateKey), h: 40 });
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['backup'], f.io), 4);
  assert.match(f.text(), /Get it: claudekit-terminal pro {3}· {3}Have a key\? claudekit-terminal activate <key>$/);
  f = fakeIo(env, { now: NOW });
  await run(['license'], f.io);
  assert.match(f.text(), /^Free\./);
  assert.equal(refreshCalls(f), 0);
  const good = makeKey();
  const [head, , sig] = good.split('.');
  const changed = `${head}.${Buffer.from(JSON.stringify({ v: 1, kid: 'a'.repeat(32), plan: 'pro', trial: false, exp: iso(NOW + 9 * 365 * DAY) })).toString('base64url')}.${sig}`;
  writeKey(env, changed);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['backup'], f.io), 4, 'a longer expiry written into the file is refused');
});

// ---------------------------------------------------------------- hooks

const ours = (command, extra = {}) => ({ hooks: [{ type: 'command', command, ...extra }] });
const theirs = { hooks: [{ type: 'command', command: 'my-own-script.sh' }] };

test('backup --auto off takes out the backup hook only: alerts, "Claude is back", the daily line and your hooks stay', async () => {
  const { env } = limitHome({ key: makeKey(), h: 40 });
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const before = {
    hooks: {
      Stop: [theirs, ours('claudekit-terminal alerts --hook', { async: true, timeout: 30 })],
      Notification: [ours('claudekit-terminal alerts --hook', { async: true, timeout: 30 })],
      StopFailure: [ours('claudekit-terminal notify --hook', { async: true, timeout: 30 })],
      SessionStart: [ours('claudekit-terminal __since --hook', { timeout: 5 })],
      SessionEnd: [theirs, ours('claudekit-terminal backup --quiet', { timeout: 60 })],
    },
  };
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(before));
  const f = fakeIo(env, { now: NOW });
  assert.equal(await run(['backup', '--auto', 'off'], f.io), 0);
  const after = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.deepEqual(after.hooks, { ...before.hooks, SessionEnd: [theirs] });

  // Without anyone else's SessionEnd hook, the event goes; nothing else changes.
  assert.deepEqual(removeOurHooksFor({ hooks: { SessionEnd: [ours('claudekit-terminal backup --quiet')], Stop: [theirs] } }, 'SessionEnd'), { settings: { hooks: { Stop: [theirs] } }, changed: true });
  assert.deepEqual(removeOurHooksFor({ hooks: { Stop: [theirs] } }, 'SessionEnd').changed, false);
});

test('alerts on puts back "Claude is back" (StopFailure) when 0.5.0\'s backup --auto off took it out', async () => {
  const { env } = limitHome({ h: 40 });
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ hooks: { Stop: [theirs] } }));
  const f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'on'], f.io), 0);
  const hooks = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).hooks;
  assert.deepEqual(hooks.StopFailure, [ours('claudekit-terminal notify --hook', { async: true, timeout: 30 })]);
  assert.deepEqual(hooks.Stop[0], theirs, 'yours stay');
  assert.ok(hooks.Notification && hooks.SessionStart);
});

// ---------------------------------------------------------------- terminal.json

test('terminal.json: a kept copy brings back a lost or unreadable file (free one, install id, counts off), never a pre-0.3.0 grant', () => {
  const { env } = tempHome();
  freeHome(env, { freeBack: { at: iso(NOW - DAY) }, installId: `ckx_${'d'.repeat(32)}`, telemetry: false });
  markSetUp(env); // installed.json: the 0.5.0 rule read a missing terminal.json beside it as a setup from before 0.3.0
  const state = loadTerminal(env, NOW);
  state.hints = { usage: '2026-12-03' };
  saveTerminal(state, env);
  assert.ok(existsSync(kit(env, 'terminal.json.bak')));
  assert.deepEqual(readdirSync(env.CLAUDEKIT_HOME).filter((name) => name.endsWith('.tmp')), []);

  rmSync(kit(env, 'terminal.json'));
  const back = loadTerminal(env, NOW);
  assert.equal(back.id, state.id);
  assert.equal(back.grandfatherUntil, null);
  assert.deepEqual(back.freeBack, { at: iso(NOW - DAY) });
  assert.equal(back.installId, `ckx_${'d'.repeat(32)}`);
  assert.equal(back.telemetry, false, 'the counts stay off');
  assert.ok(existsSync(kit(env, 'terminal.json')), 'written again');

  // Half-written by an older version (empty): read from the copy, and that file is left for its writer.
  writeFileSync(kit(env, 'terminal.json'), '');
  const fromCopy = loadTerminal(env, NOW);
  assert.equal(fromCopy.id, state.id);
  assert.equal(fromCopy.grandfatherUntil, null);
  assert.equal(readFileSync(kit(env, 'terminal.json'), 'utf8'), '');
});

test('terminal.json: someone who used ClaudeKit before 0.3.0 (no terminal.json and no copy) still keeps everything until Jan 31', () => {
  const { env } = tempHome();
  markSetUp(env);
  assert.equal(loadTerminal(env, NOW).grandfatherUntil, '2027-01-31T23:59:59.000Z');
});

// ---------------------------------------------------------------- forecast boundaries

/** The status line after one earlier reading 15 minutes before (so the 5-hour pace is known). */
function lineAt({ key = null, h = null, earlier = null, w = null }) {
  const { env } = tempHome();
  freeHome(env);
  if (key) writeKey(env, key);
  if (earlier !== null) saveState({ ...emptyState(), readings: [{ t: NOW - 15 * MIN, s: shortHash('abc'), p: 1, m: 'opus', h: earlier, hr: NOW + 3 * HOUR, w: null, wr: null }] }, env);
  return statusLineFor(lineInput({ h, w }), ['--no-color'], lineIo(env));
}

test('5-hour forecast on Free: none at 69.4% ("69%"); from 69.5%, which the line shows as "70%"', () => {
  assert.match(lineAt({ h: 69.4, earlier: 50 }), /^Opus 5\.5 │ 5h 69% · resets 2:00 PM$/);
  assert.match(lineAt({ h: 69.5, earlier: 50 }), /^Opus 5\.5 │ 5h 70% · resets 2:00 PM · out ~11:2\d AM$/);
  assert.match(lineAt({ h: 70, earlier: 50 }), /· out ~11:\d\d AM$/);
});

test('5-hour forecast with a Pro key: none at 19.4% ("19%"); from 19.5% ("20%")', () => {
  const key = makeKey();
  assert.match(lineAt({ key, h: 19.4, earlier: 10 }), /^Opus 5\.5 │ 5h 19% · resets 2:00 PM$/);
  assert.match(lineAt({ key, h: 19.5, earlier: 10 }), /^Opus 5\.5 │ 5h 20% · resets 2:00 PM · out ~1:0\d PM$/);
});

test('weekly forecast: Free none at 69.4% and from 69.5%; Pro none at 19.4% and from 19.5% (each as the line shows it)', () => {
  assert.doesNotMatch(lineAt({ w: 69.4 }), /at reset|out ~/);
  assert.match(lineAt({ w: 69.4 }), /week 69%/);
  assert.match(lineAt({ w: 69.5 }), /week 70% · Sat 9:00 AM · .*~96% at reset/);
  const key = makeKey();
  assert.doesNotMatch(lineAt({ key, w: 19.4 }), /at reset|out ~/);
  assert.match(lineAt({ key, w: 19.5 }), /week 20% · Sat 9:00 AM · .*~27% at reset/);
  assert.match(lineAt({ key, w: 20 }), /~28% at reset/);
});

// ---------------------------------------------------------------- the 7 days

test('free search and export: a chat last written exactly 7 days ago is in; one second older is Pro', async () => {
  const { env } = tempHome();
  freeHome(env);
  const inside = writeChat(env, { id: 'aaaa1111-0000-0000-0000-000000000000', title: 'Edge seven', turns: [['Fix the webhook retry', 'Done']] });
  const outside = writeChat(env, { id: 'bbbb2222-0000-0000-0000-000000000000', title: 'Edge eight', turns: [['Fix the webhook signature', 'Done']] });
  utimesSync(inside, (NOW - 7 * DAY) / 1000, (NOW - 7 * DAY) / 1000);
  utimesSync(outside, (NOW - 7 * DAY - 1000) / 1000, (NOW - 7 * DAY - 1000) / 1000);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['search', 'webhook'], f.io), 0);
  assert.match(f.text(), /Edge seven/);
  assert.doesNotMatch(f.text(), /Edge eight/);
  assert.match(f.text(), /1 more result is older than 7 days \(Pro\): claudekit-terminal pro/);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'aaaa1111', '--out', '-'], f.io), 0);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'bbbb2222', '--out', '-'], f.io), 4);
  assert.match(f.text(), /^Exporting chats older than 7 days is part of ClaudeKit Pro/);
  writeKey(env, makeKey());
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'bbbb2222', '--out', '-'], f.io), 0, 'Pro: any age');
});

// ---------------------------------------------------------------- the second "Claude is back"

test('"Claude is back" end to end: Free gets the first one, then the gate at the next limit; a Pro key gets both', async () => {
  const { env } = limitHome();
  let h = fakeIo(env, { now: NOW, stdin: stopFailure });
  h.io.startWaiter = () => {};
  await run(['notify', '--hook'], h.io);
  assert.equal(readAlert(env).free, true);
  // It fires at the reset (the waiter), and is gone.
  const w = fakeIo(env, { now: NOW + 2 * HOUR + MIN });
  await run(['__wait'], w.io);
  assert.equal(w.notified.length, 1);
  assert.equal(readAlert(env), null);
  // The next window's limit: no alert, the gate.
  saveState({ ...emptyState(), readings: [{ t: NOW + 5 * HOUR - MIN, s: shortHash('s1'), p: 1, m: 'opus', h: 100, hr: NOW + 7 * HOUR, w: 60, wr: WR }] }, env);
  h = fakeIo(env, { now: NOW + 5 * HOUR, stdin: stopFailure });
  h.io.startWaiter = () => assert.fail('the free one is used');
  await run(['notify', '--hook'], h.io);
  assert.equal(readAlert(env), null);
  assert.ok(terminalOf(env).limitGate);
  assert.ok(events(env).includes('pro_gate:notify_after_free'));

  const pro = limitHome({ key: makeKey() });
  for (const [at, reset] of [[NOW, NOW + 2 * HOUR], [NOW + 5 * HOUR, NOW + 7 * HOUR]]) {
    saveState({ ...emptyState(), readings: [{ t: at - MIN, s: shortHash('s1'), p: 1, m: 'opus', h: 100, hr: reset, w: 60, wr: WR }] }, pro.env);
    const p = fakeIo(pro.env, { now: at, stdin: stopFailure });
    let armed = 0;
    p.io.startWaiter = () => (armed += 1);
    await run(['notify', '--hook'], p.io);
    assert.equal(armed, 1);
    assert.equal(readAlert(pro.env).free, undefined);
    assert.equal(readAlert(pro.env).at, reset + 30_000);
  }
});
