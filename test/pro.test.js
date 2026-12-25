// Terminal Pro (0.3.0): the offline licence, Pro gates (split changed Dec 4: free run-out time from
// 70%, free search and export of the last 7 days), `pro` and `activate`, the Jan 31 carve-out for
// existing users, and anonymous usage counts (notice first, off switches, no content sent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run, statusLineFor } from '../lib/cli.js';
import { checkKey, useLicensePublicKeyForTests } from '../lib/license.js';
import { saveState } from '../lib/state.js';
import { T0, fakeIo, freeHome, grandfatherPro, tempHome, writeChat } from './helpers.js';

const NOW = T0 + 3_600_000;
const DAY = 86_400_000;
const pair = generateKeyPairSync('ed25519');
useLicensePublicKeyForTests(pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
const other = generateKeyPairSync('ed25519');

function makeKey({ exp = new Date(NOW + 30 * DAY).toISOString(), trial = false, kid = 'a'.repeat(32) } = {}, privateKey = pair.privateKey) {
  const body = `ckp1.${Buffer.from(JSON.stringify({ v: 1, kid, plan: 'pro', trial, exp, iat: new Date(NOW).toISOString() })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

const sentEvents = (fetched) => fetched.filter((f) => f.url.endsWith('/v1/terminal/events')).flatMap((f) => f.body.events.map((e) => `${e.e}:${e.d ?? ''}`));

test('keys: valid, expired, someone else\'s signature, garbage', () => {
  assert.equal(checkKey(makeKey(), NOW).ok, true);
  assert.equal(checkKey(makeKey({ exp: new Date(NOW - 1).toISOString() }), NOW).reason, 'expired');
  assert.equal(checkKey(makeKey({}, other.privateKey), NOW).reason, 'signature');
  assert.equal(checkKey('ckp1.nope.nope', NOW).reason, 'format');
  assert.equal(checkKey('hello', NOW).reason, 'format');
});

test('activate: a good key turns Pro on; a bad or ended one says so', async () => {
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['activate', makeKey({ trial: true })], f.io), 0);
  assert.match(f.text(), /ClaudeKit Pro is on in this terminal for your free trial, until/);
  assert.ok(sentEvents(f.fetched).includes('key_activated:trial'));
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['activate', 'not-a-key'], f.io), 1);
  assert.match(f.err.join(''), /isn't a ClaudeKit Pro key/);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['activate', makeKey({ exp: new Date(NOW - DAY).toISOString() })], f.io), 1);
  assert.match(f.text(), /That key ended on/);
});

test('Pro commands without Pro say why, count the gate, and exit 4; with a key they run', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout', turns: [['Fix the Stripe webhook', 'Done']] });
  let f;
  for (const cmd of [['notify'], ['export', '--format', 'json'], ['export', '--turns', '1'], ['fork'], ['reference'], ['backup']]) {
    f = fakeIo(env, { now: NOW });
    assert.equal(await run(cmd, f.io), 4, cmd.join(' '));
  }
  assert.match(f.text(), /^Chat backups are part of ClaudeKit Pro/);
  f = fakeIo(env, { now: NOW });
  await run(['__flush'], f.io);
  for (const feature of ['notify', 'export', 'fork', 'reference', 'backup']) assert.ok(sentEvents(f.fetched).includes(`pro_gate:${feature}`), feature);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['backup', '--quiet'], f.io), 0, 'the session-end hook stays quiet');
  assert.equal(f.out.length, 0);
  f = fakeIo(env, { now: NOW });
  await run(['activate', makeKey()], f.io);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', '--format', 'json', '--out', '-'], f.io), 0);
  assert.match(f.text(), /"title"/);
});

test('free search and export cover the last 7 days; older chats are Pro, said once a day', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeChat(env, { id: 'aaaa1111-new', title: 'Checkout', turns: [['Fix the Stripe webhook', 'Done']] });
  const old = writeChat(env, { id: 'bbbb2222-old', folder: '-elsewhere', title: 'Billing', turns: [['Stripe refunds', 'Done']] });
  const t = (NOW - 10 * DAY) / 1000;
  utimesSync(old, t, t);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['search', 'stripe'], f.io), 0);
  assert.match(f.text(), /^1 chat from the last 7 days mentions "stripe"/);
  assert.match(f.text(), /1 more result is older than 7 days \(Pro\): claudekit-terminal pro$/);
  assert.doesNotMatch(f.text(), /refunds/);
  f = fakeIo(env, { now: NOW });
  await run(['search', 'stripe'], f.io);
  assert.doesNotMatch(f.text(), /older than 7 days/, 'once a day');
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['search', 'refunds'], f.io), 0);
  assert.equal(f.text(), 'No chat from the last 7 days mentions "refunds".');
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'aaaa1111', '--out', '-'], f.io), 0, 'a recent chat exports free');
  assert.match(f.text(), /Fix the Stripe webhook/);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'bbbb2222', '--out', '-'], f.io), 4);
  assert.match(f.text(), /^Exporting chats older than 7 days is part of ClaudeKit Pro/);
  f = fakeIo(env, { now: NOW });
  await run(['__flush'], f.io);
  const sent = sentEvents(f.fetched);
  assert.ok(sent.includes('pro_gate:search_history') && sent.includes('pro_gate:export_history'));
  assert.ok(!sent.includes('pro_gate:search'), 'search itself is free');
  f = fakeIo(env, { now: NOW });
  await run(['activate', makeKey()], f.io);
  f = fakeIo(env, { now: NOW });
  await run(['search', 'stripe'], f.io);
  assert.match(f.text(), /^2 chats mention "stripe"/);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', 'bbbb2222', '--out', '-'], f.io), 0);
});

test('free commands stay free: usage (with one Pro hint a day), week, map, tokens, pins, brief', async () => {
  const { env } = tempHome();
  freeHome(env);
  const hr = NOW + 2 * 3_600_000;
  const r = (min, p, h) => ({ t: NOW - min * 60_000, s: 5, p, m: 'opus', h, hr, w: 40, wr: NOW + 3 * DAY, c: 10 });
  saveState({ v: 1, readings: [r(40, 1, 42), r(30, 2, 47), r(20, 3, 52), r(10, 4, 57), r(0, 5, 62)], hits: [] }, env);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['usage'], f.io), 0);
  assert.match(f.text(), /Session \(5h\)\s+62%/);
  assert.doesNotMatch(f.text(), /At this pace: runs out|replies left on/);
  assert.match(f.text(), /Pro: when you'll run out from 20% used \(free shows it from 70%\), and replies left\. claudekit-terminal pro/);
  f = fakeIo(env, { now: NOW });
  await run(['usage'], f.io);
  assert.doesNotMatch(f.text(), /Pro: when/, 'one hint a day');
  f = fakeIo(env, { now: NOW });
  await run(['__flush'], f.io);
  assert.ok(sentEvents(f.fetched).includes('pro_gate:forecast'));
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout' });
  for (const cmd of [['week'], ['map'], ['pins'], ['brief'], ['prompts'], ['docs']]) {
    f = fakeIo(env, { now: NOW });
    assert.equal(await run(cmd, f.io), 0, cmd[0]);
  }
});

test('free shows the run-out time from 70% used; replies left stay Pro', async () => {
  const { env } = tempHome();
  freeHome(env);
  const hr = NOW + 2 * 3_600_000;
  const r = (min, p, h) => ({ t: NOW - min * 60_000, s: 5, p, m: 'opus', h, hr, w: 40, wr: NOW + 3 * DAY, c: 10 });
  saveState({ v: 1, readings: [r(40, 1, 55), r(30, 2, 60), r(20, 3, 65), r(10, 4, 70), r(0, 5, 75)], hits: [] }, env);
  const f = fakeIo(env, { now: NOW });
  await run(['usage'], f.io);
  assert.match(f.text(), /At this pace: runs out ~/);
  assert.doesNotMatch(f.text(), /replies left on/);
  assert.match(f.text(), /Pro: about how many replies you have left at this pace\./);
});

test('the status line: free run-out time from 70%, Pro from 20% plus replies left', () => {
  const input = (used, prompt) => JSON.stringify({
    session_id: 'abc', prompt_id: prompt, model: { id: 'claude-opus-5-5', display_name: 'Opus' },
    rate_limits: { five_hour: { used_percentage: used, resets_at: Math.floor((NOW + 2 * 3_600_000) / 1000) } },
  });
  const lines = (env) => {
    const at = (m) => fakeIo(env, { now: NOW + m * 60_000 }).io;
    statusLineFor(input(20, 'p1'), ['--no-color'], at(0));
    statusLineFor(input(30, 'p2'), ['--no-color'], at(10));
    statusLineFor(input(40, 'p3'), ['--no-color'], at(20));
    const mid = statusLineFor(input(50, 'p4'), ['--no-color'], at(30));
    return [mid, statusLineFor(input(70, 'p5'), ['--no-color'], at(40))];
  };
  const free = tempHome();
  freeHome(free.env);
  const [freeMid, freeHigh] = lines(free.env);
  assert.match(freeMid, /^Opus │ 5h 50% \+10% · resets 1:00 PM$/, 'no forecast below 70% on free');
  assert.match(freeHigh, /^Opus │ 5h 70% \+20% · resets 1:00 PM · out ~12:\d\d PM$/, 'free: run-out time, no replies left');
  const pro = tempHome();
  grandfatherPro(pro.env);
  const [proMid, proHigh] = lines(pro.env);
  assert.match(proMid, /· out ~12:\d\d PM/, 'Pro: from 20%');
  assert.match(proHigh, /· out ~12:\d\d PM · ~\d+ repl(y|ies) left/);
});

test('existing users keep everything until Jan 31, told once in a command and on the line', async () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'installed.json'), JSON.stringify({ v: 1, skills: {} }));
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout', turns: [['Fix the webhook', 'Done']] });
  const line = statusLineFor(JSON.stringify({ model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + 3_600_000) / 1000) } } }), ['--no-color'], fakeIo(env, { now: NOW }).io);
  assert.match(line, /│ ClaudeKit Pro free for you until Jan 31$/);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['export', '--format', 'json', '--out', '-'], f.io), 0);
  assert.match(f.err.join('\n'), /stay free for you until Jan 31, 2027/);
  f = fakeIo(env, { now: NOW });
  await run(['search', 'webhook'], f.io);
  assert.doesNotMatch(f.err.join('\n'), /stay free for you/, 'once');
  f = fakeIo(env, { now: Date.parse('2027-02-01T12:00:00Z') });
  assert.equal(await run(['export', '--format', 'json', '--out', '-'], f.io), 4, 'after Jan 31 it is Pro');
});

test('new users are not grandfathered; the usage-count notice comes first, once', async () => {
  const { env } = tempHome();
  let f = fakeIo(env, { now: NOW });
  await run(['tokens', 'x'], f.io).catch(() => 1);
  assert.match(f.err.join('\n'), /sends anonymous usage counts/);
  const state = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
  assert.equal(state.grandfatherUntil, null);
  assert.match(state.id, /^ckt_[a-f0-9]{32}$/);
  f = fakeIo(env, { now: NOW });
  await run(['docs'], f.io);
  assert.doesNotMatch(f.err.join('\n'), /usage counts/);
});

test('0.3.1: the notice says setups may appear on claudekit.app; earlier users are told once', async () => {
  const fresh = tempHome();
  let f = fakeIo(fresh.env, { now: NOW });
  await run(['docs'], f.io);
  assert.match(f.err.join('\n'), /Setups may appear on claudekit\.app as 'someone in <country> set it up', with no other detail\./);
  f = fakeIo(fresh.env, { now: NOW });
  await run(['docs'], f.io);
  assert.equal(f.err.join('\n'), '', 'new users are not told twice');

  const earlier = tempHome();
  f = fakeIo(earlier.env, { now: NOW });
  await run(['docs'], f.io);
  const path = join(earlier.env.CLAUDEKIT_HOME, 'terminal.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...saved, noticeShown: { telemetry: true } }));
  f = fakeIo(earlier.env, { now: NOW });
  await run(['docs'], f.io);
  assert.match(f.err.join('\n'), /^New in 0\.3\.1: Setups may appear on claudekit\.app/);
  f = fakeIo(earlier.env, { now: NOW });
  await run(['docs'], f.io);
  assert.equal(f.err.join('\n'), '', 'once');

  writeFileSync(path, JSON.stringify({ ...saved, telemetry: false, noticeShown: { telemetry: true } }));
  f = fakeIo(earlier.env, { now: NOW });
  await run(['docs'], f.io);
  assert.equal(f.err.join('\n'), '', 'nothing to say when counts are off');
});

test('counts: never before the notice from the status line; off, DO_NOT_TRACK and CI send nothing', async () => {
  const silent = tempHome();
  const s = fakeIo(silent.env, { now: NOW });
  let spawned = 0;
  s.io.flushInBackground = () => { spawned += 1; };
  statusLineFor(JSON.stringify({ model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + 3_600_000) / 1000) } } }), [], s.io);
  assert.equal(spawned, 0, 'a status-line-only user is never counted before seeing the notice');
  assert.ok(!existsSync(join(silent.env.CLAUDEKIT_HOME, 'events.json')));

  for (const extra of [{ DO_NOT_TRACK: '1' }, { CI: 'true' }, { CLAUDEKIT_TELEMETRY: '0' }]) {
    const { env } = tempHome();
    freeHome(env);
    const f = fakeIo({ ...env, ...extra }, { now: NOW });
    await run(['docs'], f.io);
    assert.equal(f.fetched.length, 0, JSON.stringify(extra));
  }
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW });
  await run(['telemetry', 'off'], f.io);
  assert.match(f.text(), /Usage counts are off/);
  f = fakeIo(env, { now: NOW });
  await run(['docs'], f.io);
  assert.equal(f.fetched.length, 0);
});

test('what is sent is allowlisted words only: never search words, paths, titles or keys', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeChat(env, { id: 'aaaa1111-x', title: 'Top secret merger', turns: [['secret-merger-plan', 'ok']] });
  const key = makeKey();
  let f = fakeIo(env, { now: NOW });
  await run(['activate', key], f.io);
  const bodies = [];
  for (const cmd of [['search', 'secret-merger-plan'], ['export', '--out', '-'], ['prompts', 'add', 'My private prompt', 'text'], ['tokens', '/Users/me/private.txt'], ['search', '--limit=secret-5', 'merger']]) {
    f = fakeIo(env, { now: NOW });
    await run(cmd, f.io).catch(() => 1);
    bodies.push(...f.fetched.map((x) => JSON.stringify(x.body)));
  }
  // Commands send about once an hour; send what is queued now.
  f = fakeIo(env, { now: NOW });
  await run(['__flush'], f.io);
  bodies.push(...f.fetched.map((x) => JSON.stringify(x.body)));
  const all = bodies.join('\n');
  assert.ok(all.length > 0, 'something was counted');
  for (const secret of ['secret', 'merger', 'Users/me', 'private', key.slice(5, 30)]) assert.ok(!all.includes(secret), secret);
  for (const body of bodies) {
    const parsed = JSON.parse(body);
    assert.deepEqual(Object.keys(parsed).sort(), ['events', 'node', 'os', 'tid', 'v']);
    for (const e of parsed.events) assert.ok(Object.keys(e).every((k) => ['e', 'd', 'at', 'c', 'ms', 'f'].includes(k)), JSON.stringify(e));
  }
  const commands = bodies.flatMap((b) => JSON.parse(b).events).filter((e) => e.e === 'command');
  assert.ok(commands.some((e) => e.d === 'search' && e.c === 0 && Number.isInteger(e.ms)), 'exit code and duration');
  assert.ok(commands.some((e) => e.d === 'search' && JSON.stringify(e.f) === '["limit"]'), 'flag names only');
  for (const body of bodies) {
  }
});

test('commands send about once an hour, sooner for the funnel steps', async () => {
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW });
  await run(['docs'], f.io);
  assert.equal(f.fetched.length, 1, 'first send');
  f = fakeIo(env, { now: NOW + 10 * 60_000 });
  await run(['docs'], f.io);
  assert.equal(f.fetched.length, 0, 'not again within the hour');
  f = fakeIo(env, { now: NOW + 61 * 60_000 });
  await run(['docs'], f.io);
  assert.equal(f.fetched.length, 1, 'after an hour');
  f = fakeIo(env, { now: NOW + 62 * 60_000 });
  await run(['activate', makeKey()], f.io);
  assert.equal(f.fetched.length, 1, 'activate sends at once');
  assert.ok(sentEvents(f.fetched).includes('signal:linked_extension'));
});

test('pro: shows the offer, opens a terminal checkout, and picks the key up when it arrives', async () => {
  const { env } = tempHome();
  freeHome(env);
  let calls = 0;
  const key = makeKey();
  const f = fakeIo(env, {
    now: NOW,
    stdin: '',
    routes: {
      '/v1/offer': { yearlyOffer: { name: 'Holiday price', priceCents: 2000, endsAt: '2026-12-31T18:29:59.000Z' }, prices: { yearlyCents: 2800, monthlyCents: 400 } },
      '/v1/terminal/key': () => ((calls += 1) >= 3 ? { ok: true, key } : null),
    },
  });
  f.io.stdinIsTTY = true;
  assert.equal(await run(['pro'], f.io), 0);
  assert.match(f.text(), /Holiday price: \$20 for your first year \(then \$28\/year\), until Dec 31\. Or \$4\/month\./);
  assert.equal(f.opened.length, 1);
  assert.match(f.opened[0], /\/v1\/billing\/checkout\?period=yearly&installId=ckx_[a-f0-9]{32}&source=terminal$/);
  assert.match(f.text(), /ClaudeKit Pro is on in this terminal until/);
  assert.ok(sentEvents(f.fetched).includes('upgrade_open:pro_command'));
  assert.ok(sentEvents(f.fetched).includes('key_activated:paid'));
  const g = fakeIo(env, { now: NOW });
  await run(['license'], g.io);
  assert.match(g.text(), /ClaudeKit Pro is on until/);
});

test('activate takes a team code: redeems it for this terminal, then fetches the key', async () => {
  const { env } = tempHome();
  freeHome(env);
  const key = makeKey();
  const redeemed = [];
  let f = fakeIo(env, {
    now: NOW,
    routes: {
      '/v1/team/redeem': (_url, init) => (redeemed.push(JSON.parse(init.body)), { ok: true, endsAt: '2027-12-04T23:59:59.000Z' }),
      '/v1/terminal/key': { ok: true, key },
    },
  });
  assert.equal(await run(['activate', 'ck-team-7k3m-q9xd-2hpa'], f.io), 0);
  assert.match(f.text(), /^Team Pro is on in this terminal until/);
  assert.equal(redeemed.length, 1);
  assert.match(redeemed[0].installId, /^ckx_[a-f0-9]{32}$/);
  assert.equal(redeemed[0].code, 'ck-team-7k3m-q9xd-2hpa');
  assert.ok(sentEvents(f.fetched).includes('key_activated:team'));
  f = fakeIo(env, { now: NOW });
  await run(['license'], f.io);
  assert.match(f.text(), /ClaudeKit Pro is on until/);

  const other = tempHome();
  freeHome(other.env);
  f = fakeIo(other.env, { now: NOW, routes: { '/v1/team/redeem': { ok: false, error: 'That team code is already used on another computer.' } } });
  assert.equal(await run(['activate', 'CK-TEAM-7K3M-Q9XD-2HPA'], f.io), 1);
  assert.equal(f.text(), 'That team code is already used on another computer.');
});

test('an ended key is refreshed quietly when Pro is still on', async () => {
  const { env } = tempHome();
  freeHome(env);
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'license.json'), JSON.stringify({ key: makeKey({ exp: new Date(NOW - DAY).toISOString() }) }));
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout', turns: [['Fix the webhook', 'Done']] });
  const f = fakeIo(env, { now: NOW, routes: { '/v1/terminal/refresh': { ok: true, key: makeKey() } } });
  assert.equal(await run(['search', 'webhook'], f.io), 0);
  assert.ok(checkKey(JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'license.json'), 'utf8')).key, NOW).ok);
});

test('pro: the checkout counts are sent before the wait, so a Ctrl+C during the payment does not keep them back', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env, {
    now: NOW,
    stdin: '',
    routes: {
      '/v1/offer': { prices: { yearlyCents: 2800, monthlyCents: 400 } },
      '/v1/terminal/key': () => null,
    },
  });
  f.io.stdinIsTTY = true;
  await run(['pro'], f.io);
  const firstPoll = f.fetched.findIndex((x) => x.url.includes('/v1/terminal/key'));
  const sentBefore = sentEvents(f.fetched.slice(0, firstPoll));
  assert.ok(firstPoll > 0, 'it waits for the key');
  assert.ok(sentBefore.includes('upgrade_open:pro_command'), JSON.stringify(sentBefore));
  assert.ok(sentBefore.includes('checkout_start:yearly'), JSON.stringify(sentBefore));
});

// Jan 1, 2027 00:00 IST: the checkout's 7 free days follow the price.
test('offer line: from Jan 1, 2027 00:00 IST it adds the checkout\'s 7 free days, never before', async () => {
  const { CHECKOUT_TRIAL_FROM, CHECKOUT_TRIAL_LINE, checkoutTrialLine, offerLine } = await import('../lib/pro.js');
  const SWITCH = Date.parse('2026-12-31T18:30:00Z');
  assert.equal(Date.parse(CHECKOUT_TRIAL_FROM), SWITCH);
  assert.equal(CHECKOUT_TRIAL_LINE, 'Pro comes with 7 days free at checkout. Cancel within 7 days and you pay nothing.');
  assert.ok(CHECKOUT_TRIAL_LINE.length < 160);
  assert.doesNotMatch(CHECKOUT_TRIAL_LINE, /no card|nothing to cancel|starts by itself|turns off by itself/i);
  assert.equal(checkoutTrialLine(null, SWITCH - 1000), '');
  assert.equal(checkoutTrialLine(null, SWITCH), CHECKOUT_TRIAL_LINE);
  // The backend's change time leads while it sends one.
  const later = { priceChange: { at: '2027-01-15T18:30:00.000Z' } };
  assert.equal(checkoutTrialLine(later, SWITCH + 1000), '');
  assert.equal(checkoutTrialLine(later, Date.parse('2027-01-15T18:30:00Z')), CHECKOUT_TRIAL_LINE);
  // Before: the holiday line as it was; after: the new prices and the 7 days.
  const holiday = { yearlyOffer: { name: 'Holiday price', priceCents: 2000, endsAt: '2026-12-31T18:29:59.000Z' }, prices: { yearlyCents: 2800, monthlyCents: 400 }, priceChange: { at: '2026-12-31T18:30:00.000Z' } };
  assert.equal(offerLine(holiday, SWITCH - 60_000), 'Holiday price: $20 for your first year (then $28/year), until Dec 31. Or $4/month.');
  assert.equal(offerLine({ prices: { yearlyCents: 2900, monthlyCents: 1000 } }, SWITCH + 60_000), `$29/year or $10/month. ${CHECKOUT_TRIAL_LINE}`);
  assert.equal(offerLine(null, SWITCH + 60_000), `See prices at claudekit.app/pricing. ${CHECKOUT_TRIAL_LINE}`);
});
