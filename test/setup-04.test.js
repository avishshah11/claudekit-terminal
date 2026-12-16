// 0.4 #1, #2 and #7: the Claude Code plugin's first-use setup, `setup --key` in one command with the
// first report ("your Claude week so far"), and tracking: the `ref` word, `setup_error` (step and
// kind only) and the optional remove reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run } from '../lib/cli.js';
import { useLicensePublicKeyForTests } from '../lib/license.js';
import { saveState } from '../lib/state.js';
import { readRef, readRemoveReason, setupErrorDetail, REFS, REMOVE_REASONS, SETUP_ERROR_KINDS, SETUP_STEPS } from '../lib/telemetry.js';
import { T0, fakeIo, freeHome, tempHome, writeChat } from './helpers.js';

const NOW = T0 + 3_600_000;
const DAY = 86_400_000;
const pair = generateKeyPairSync('ed25519');
useLicensePublicKeyForTests(pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));

function makeKey({ exp = new Date(NOW + 30 * DAY).toISOString(), trial = false } = {}) {
  const body = `ckp1.${Buffer.from(JSON.stringify({ v: 1, kid: 'a'.repeat(32), plan: 'pro', trial, exp, iat: new Date(NOW).toISOString() })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), pair.privateKey).toString('base64url')}`;
}

const sent = (fetched) => fetched.filter((f) => f.url.endsWith('/v1/terminal/events')).flatMap((f) => f.body.events);
const sentWords = (fetched) => sent(fetched).map((e) => `${e.e}:${e.d ?? ''}`);
const settingsOf = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const terminalOf = (env) => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
const ok = { '/v1/terminal/events': { ok: true } };

// ---------------------------------------------------------------- setup --key (#2)

test('setup --key sets up and turns Pro on in one command; the key never leaves the computer', async () => {
  const { env } = tempHome();
  freeHome(env);
  const key = makeKey({ trial: true });
  const f = fakeIo(env, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--key', key, '--ref', 'extension'], f.io), 0);
  const text = f.text();
  assert.match(text, /^ClaudeKit is set up\.\n\n/);
  assert.match(text, /\n\nOpen Claude Code and send one message: on Claude Pro, Max or Ultra, your limits appear at the bottom\.$/);
  assert.match(text, /\nPro is on in this terminal: the same licence as your ClaudeKit browser extension\.\n/);
  assert.match(text, /✓ "Claude is back": a notification when your limit resets, even after you've left the terminal/);
  assert.match(settingsOf(env).statusLine.command, /claudekit-terminal statusline/);
  assert.ok(existsSync(join(env.CLAUDEKIT_HOME, 'license.json')) || readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
  const words = sentWords(f.fetched);
  for (const w of ['ref:extension', 'setup:done', 'key_activated:trial', 'signal:linked_extension', 'command:setup']) assert.ok(words.includes(w), w);
  const command = sent(f.fetched).find((e) => e.e === 'command');
  assert.deepEqual(command.f.sort(), ['key', 'ref']);
  assert.ok(!JSON.stringify(f.fetched).includes(key.slice(5, 40)), 'only flag names, never the key');
});

test('setup --key with a bad key still sets up, and says why the key failed and what to run', async () => {
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--key', 'CK-not-a-key'], f.io), 0);
  assert.match(f.text(), /\nSetup finished, but that key didn't work \(it isn't a ClaudeKit Pro key\)\. Copy it again from the ClaudeKit popup \(Use Pro in your terminal\), then run: claudekit-terminal activate <key>\n/);
  assert.ok(settingsOf(env).statusLine);
  assert.ok(sentWords(f.fetched).includes('setup_error:key_other'));
  assert.ok(sentWords(f.fetched).includes('setup:done'));
  const other = tempHome().env;
  freeHome(other);
  f = fakeIo(other, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--key', makeKey({ exp: new Date(NOW - DAY).toISOString() })], f.io), 0);
  assert.match(f.text(), /that key didn't work \(it ended on Dec 2, 2026\)/);
  f = fakeIo(other, { now: NOW });
  assert.equal(await run(['setup', '--key'], f.io), 1);
  assert.match(f.err.join('\n'), /Paste your key after --key/);
});

test('already set up: setup --key only turns Pro on', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW, routes: ok }).io);
  let f = fakeIo(env, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--key', makeKey()], f.io), 0);
  assert.equal(f.text(), 'ClaudeKit was already set up. Pro is on now.');
  assert.ok(sentWords(f.fetched).includes('key_activated:paid'));
  f = fakeIo(env, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--key', 'nope'], f.io), 1);
  assert.match(f.text(), /^ClaudeKit was already set up, but that key didn't work \(it isn't a ClaudeKit Pro key\)\./);
});

test('setup --key takes a team code too (redeemed for this terminal, then the key is fetched)', async () => {
  const { env } = tempHome();
  freeHome(env);
  const key = makeKey();
  const f = fakeIo(env, { now: NOW, routes: { ...ok, '/v1/team/redeem': { ok: true }, '/v1/terminal/key': { key } } });
  assert.equal(await run(['setup', '--key', 'CK-TEAM-7K3M-Q9XD-2HPA'], f.io), 0);
  assert.match(f.text(), /Pro is on in this terminal: the same licence as your ClaudeKit browser extension\./);
  assert.ok(sentWords(f.fetched).includes('key_activated:team'));
  const refused = tempHome().env;
  freeHome(refused);
  const r = fakeIo(refused, { now: NOW, routes: { ...ok, '/v1/team/redeem': { ok: false, error: 'That team code is already used on another computer.' } } });
  assert.equal(await run(['setup', '--key', 'CK-TEAM-7K3M-Q9XD-2HPA'], r.io), 0);
  assert.match(r.text(), /that key didn't work \(That team code is already used on another computer\)/);
});

// ---------------------------------------------------------------- the first report (#2)

test('the first report: your Claude week so far from the readings here, and the chats line', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeChat(env, { id: 'a1' });
  writeChat(env, { id: 'b2', folder: '-work-api' });
  saveState({ v: 1, hits: [], days: [], readings: [{ t: NOW - 60_000, s: 1, p: 1, m: 'opus', h: 62, hr: NOW + 2 * 3_600_000, w: 41, wr: NOW + 3 * DAY, c: 10 }] }, env);
  const f = fakeIo(env, { now: NOW });
  assert.equal(await run(['setup'], f.io), 0);
  assert.match(f.text(), /\nYour Claude week so far \(from this computer\):\n {2}5-hour {2}62% {2}resets 1:00 PM\n {2}week {4}41% {2}resets Sun 11:00 AM · about 20% a day\n {2}chats {3}2 on this computer\n\nNext: claudekit-terminal usage · claudekit-terminal search <words> · claudekit-terminal docs\n/);
});

test('the first report never prints a number it doesn\'t have: stale readings and no chats print nothing', async () => {
  const { env } = tempHome();
  freeHome(env);
  saveState({ v: 1, hits: [], days: [], readings: [{ t: NOW - 9 * 3_600_000, s: 1, p: 1, m: 'opus', h: 62, hr: NOW - 3_600_000, w: 41, wr: NOW - 1, c: 10 }] }, env);
  const f = fakeIo(env, { now: NOW });
  assert.equal(await run(['setup'], f.io), 0);
  assert.doesNotMatch(f.text(), /5-hour|week {4}|chats {3}|Your Claude week so far|On this computer/);
});

// ---------------------------------------------------------------- setup_error and ref (#7)

test('ref: one allow-listed word, counted once per value; anything else is "other"', async () => {
  assert.deepEqual(REFS, ['site', 'extension', 'plugin', 'readme', 'x', 'reddit', 'hn', 'github', 'other']);
  assert.equal(readRef('SITE'), 'site');
  assert.equal(readRef('my-blog'), 'other');
  assert.equal(readRef(''), null);
  assert.equal(readRef(true), null);
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW, routes: ok });
  await run(['setup', '--ref', 'site'], f.io);
  assert.equal(sentWords(f.fetched).filter((w) => w.startsWith('ref:')).join(), 'ref:site');
  assert.equal(terminalOf(env).ref, 'site');
  f = fakeIo(env, { now: NOW, routes: ok });
  await run(['setup', '--ref', 'site'], f.io);
  assert.equal(sentWords(f.fetched).filter((w) => w.startsWith('ref:')).length, 0, 'the same word again is not re-sent');
  f = fakeIo(env, { now: NOW, routes: ok });
  await run(['setup', '--ref', 'https://example.com/?u=me'], f.io);
  assert.deepEqual(sentWords(f.fetched).filter((w) => w.startsWith('ref:')), ['ref:other']);
  assert.ok(!JSON.stringify(f.fetched).includes('example.com'));
});

test('setup_error: step and kind only; settings.json that isn\'t JSON is left alone, with one line to fix it', async () => {
  assert.equal(setupErrorDetail('settings', { code: 'EACCES' }), 'settings_perm');
  assert.equal(setupErrorDetail('copy', { code: 'CK_NODE' }), 'copy_node');
  assert.equal(setupErrorDetail('nonsense', new Error('x')), 'settings_other');
  for (const step of SETUP_STEPS) for (const kind of SETUP_ERROR_KINDS) assert.match(`${step}_${kind}`, /^[a-z0-9_]{2,20}$/);
  const { env } = tempHome();
  freeHome(env);
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{ "model": "opus", ');
  const f = fakeIo(env, { now: NOW, routes: ok });
  assert.equal(await run(['setup', '--ref', 'readme'], f.io), 1);
  assert.match(f.err.join('\n'), /settings\.json isn't valid JSON, so ClaudeKit left it alone\. Fix it, then run this again\.\nStill stuck\? https:\/\/github\.com\/avishshah11\/claudekit-terminal\/issues/);
  assert.equal(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'), '{ "model": "opus", ');
  const words = sentWords(f.fetched);
  assert.ok(words.includes('setup_error:settings_parse'), words.join());
  assert.ok(words.includes('setup_step:failed'));
  assert.ok(!JSON.stringify(sent(f.fetched)).includes(env.HOME), 'never a path');
});

test('setup_error: a folder ClaudeKit may not write to is reported as perm, with the fix', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { env } = tempHome();
  freeHome(env);
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{}');
  chmodSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 0o444);
  chmodSync(env.CLAUDE_CONFIG_DIR, 0o555);
  try {
    const f = fakeIo(env, { now: NOW, routes: ok });
    assert.equal(await run(['setup'], f.io), 1);
    assert.match(f.err.join('\n'), /^ClaudeKit couldn't write a file it needs \((EACCES|EPERM): no permission\)\. Check that you own ~\/\.claude and ~\/\.claudekit, then run: claudekit-terminal setup$/m);
    assert.ok(sentWords(f.fetched).includes('setup_error:settings_perm'));
  } finally {
    chmodSync(env.CLAUDE_CONFIG_DIR, 0o755);
  }
});

// ---------------------------------------------------------------- remove reason (#7)

test('remove asks why (optional), sends one word or nothing', async () => {
  assert.deepEqual(REMOVE_REASONS, ['too_noisy', 'broken', 'not_needed', 'other']);
  assert.equal(readRemoveReason('1'), 'too_noisy');
  assert.equal(readRemoveReason(' 3 '), 'not_needed');
  assert.equal(readRemoveReason(''), null);
  assert.equal(readRemoveReason('it ate my homework'), null);
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW, routes: ok }).io);
  const f = fakeIo(env, { now: NOW, routes: ok });
  const asked = [];
  f.io.ask = async (q) => (asked.push(q), '2');
  assert.equal(await run(['remove'], f.io), 0);
  assert.equal(asked[0], "Why are you removing ClaudeKit? (optional, press Enter to skip)\n  1  too noisy   2  something didn't work   3  don't need it   4  other\n> ");
  assert.match(f.text(), /Thanks for saying why\.$/);
  const words = sentWords(f.fetched);
  assert.ok(words.includes('remove_reason:broken'));
  assert.ok(words.includes('remove:done'));
  // Enter skips: no reason sent.
  await run(['setup'], fakeIo(env, { now: NOW, routes: ok }).io);
  const skip = fakeIo(env, { now: NOW, routes: ok });
  skip.io.ask = async () => '';
  await run(['remove'], skip.io);
  assert.ok(!sentWords(skip.fetched).some((w) => w.startsWith('remove_reason')));
  assert.doesNotMatch(skip.text(), /Thanks/);
});

test('remove never asks when counts are off, or when nobody can answer', async () => {
  const { env } = tempHome();
  freeHome(env, { telemetry: false });
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const f = fakeIo(env, { now: NOW });
  f.io.ask = async () => assert.fail('no question with counts off');
  assert.equal(await run(['remove'], f.io), 0);
  const other = tempHome().env;
  freeHome(other);
  await run(['setup'], fakeIo(other, { now: NOW, routes: ok }).io);
  const g = fakeIo(other, { now: NOW, routes: ok });
  g.io.ask = null;
  assert.equal(await run(['remove'], g.io), 0);
});

test('remove --all sends the reason from memory, then deletes ~/.claudekit and leaves nothing behind', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW, routes: ok }).io);
  const f = fakeIo(env, { now: NOW, routes: ok });
  f.io.ask = async () => '1';
  assert.equal(await run(['remove', '--all'], f.io), 0);
  assert.deepEqual(sentWords(f.fetched), ['remove:all', 'remove_reason:too_noisy']);
  assert.equal(existsSync(env.CLAUDEKIT_HOME), false);
  // --reason works without a terminal (and only takes the allow-listed words).
  const other = tempHome().env;
  freeHome(other);
  await run(['setup'], fakeIo(other, { now: NOW, routes: ok }).io);
  const g = fakeIo(other, { now: NOW, routes: ok });
  g.io.ask = null;
  await run(['remove', '--reason', 'not_needed'], g.io);
  assert.ok(sentWords(g.fetched).includes('remove_reason:not_needed'));
});

test('remove mentions the plugin when Claude Code still has it on', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const s = settingsOf(env);
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ ...s, enabledPlugins: { 'claudekit@claudekit': true } }));
  const f = fakeIo(env, { now: NOW });
  f.io.ask = async () => '';
  await run(['remove'], f.io);
  assert.match(f.text(), /The ClaudeKit plugin is still installed in Claude Code\. It won't set ClaudeKit up again; remove it too with: \/plugin uninstall claudekit/);
  assert.deepEqual(settingsOf(env).enabledPlugins, { 'claudekit@claudekit': true }, 'plugin settings are left alone');
});

// ---------------------------------------------------------------- the plugin (#1)

function pluginIo(env, extra = {}) {
  const f = fakeIo(env, { now: NOW, routes: ok, ...extra });
  f.io.stdinIsTTY = false;
  f.io.ask = null;
  f.io.self = { run: 'node "/plugins/cache/claudekit/0.4.0/bin/claudekit-terminal.js"', say: 'node "/plugins/cache/claudekit/0.4.0/bin/claudekit-terminal.js"' };
  f.io.installApp = (e) => {
    mkdirSync(join(e.CLAUDEKIT_HOME, 'app'), { recursive: true });
    writeFileSync(join(e.CLAUDEKIT_HOME, 'app', 'package.json'), JSON.stringify({ version: '0.4.0' }));
  };
  return f;
}

test('plugin first use: sets up with no questions, through its own copy, and says so once as a message', async () => {
  const { env, root } = tempHome();
  const data = join(root, 'plugin-data');
  const penv = { ...env, CLAUDE_PLUGIN_DATA: data };
  const f = pluginIo(penv);
  assert.equal(await run(['__plugin-start'], f.io), 0);
  assert.equal(f.out.length, 1);
  const message = JSON.parse(f.out[0]).systemMessage;
  assert.match(message, /^ClaudeKit is set up: your limits show in the status line after Claude's first reply/);
  assert.match(message, /Undo it all: npx claudekit-terminal remove/);
  // The usage-counts notice is shown here, in Claude Code, before anything is counted.
  assert.match(message, /sends anonymous usage counts/);
  assert.equal(terminalOf(env).noticeShown.telemetry, true);
  // Through setup's own copy, never the plugin's versioned folder.
  assert.match(settingsOf(env).statusLine.command, /\.claudekit[\\/]+app[\\/]+bin[\\/]+claudekit-terminal\.js" statusline$/);
  assert.ok(settingsOf(env).hooks.Stop);
  const words = sentWords(f.fetched);
  assert.ok(words.includes('ref:plugin') && words.includes('setup:done'), words.join());
  assert.ok(existsSync(join(data, 'setup.json')));
  // Next session: silent.
  const again = pluginIo(penv);
  assert.equal(await run(['__plugin-start'], again.io), 0);
  assert.deepEqual(again.out, []);
});

test('plugin: keeps someone\'s own status line (ClaudeKit\'s goes below it)', async () => {
  const { env, root } = tempHome();
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'my-line' } }));
  const f = pluginIo({ ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') });
  assert.equal(await run(['__plugin-start'], f.io), 0);
  assert.match(settingsOf(env).statusLine.command, /statusline --chain$/);
  assert.equal(JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'installed.json'), 'utf8')).chain, 'my-line');
});

test('plugin: after `remove`, it does not set ClaudeKit up again (reinstalling the plugin starts over)', async () => {
  const { env, root } = tempHome();
  const penv = { ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') };
  await run(['__plugin-start'], pluginIo(penv).io);
  const r = fakeIo(env, { now: NOW });
  r.io.ask = async () => '';
  await run(['remove'], r.io);
  assert.equal(settingsOf(env).statusLine, undefined);
  const f = pluginIo(penv);
  assert.equal(await run(['__plugin-start'], f.io), 0);
  assert.deepEqual(f.out, []);
  assert.equal(settingsOf(env).statusLine, undefined);
  // A fresh plugin data folder (reinstalled): sets up again.
  const fresh = pluginIo({ ...env, CLAUDE_PLUGIN_DATA: join(root, 'd2') });
  await run(['__plugin-start'], fresh.io);
  assert.ok(settingsOf(env).statusLine);
});

test('plugin: set up with npx first, then removed: the plugin respects that too', async () => {
  const { env, root } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const penv = { ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') };
  const quiet = pluginIo(penv);
  assert.equal(await run(['__plugin-start'], quiet.io), 0);
  assert.deepEqual(quiet.out, []);
  assert.ok(existsSync(join(root, 'd', 'setup.json')), 'remembers it saw ClaudeKit set up');
  const r = fakeIo(env, { now: NOW });
  r.io.ask = async () => '';
  await run(['remove'], r.io);
  const after = pluginIo(penv);
  await run(['__plugin-start'], after.io);
  assert.equal(settingsOf(env).statusLine, undefined);
});

test('plugin: a newer plugin refreshes setup\'s own copy', async () => {
  const { env, root } = tempHome();
  const penv = { ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') };
  await run(['__plugin-start'], pluginIo(penv).io);
  writeFileSync(join(env.CLAUDEKIT_HOME, 'app', 'package.json'), JSON.stringify({ version: '0.3.5' }));
  const f = pluginIo(penv);
  let copied = 0;
  f.io.installApp = () => (copied += 1);
  await run(['__plugin-start'], f.io);
  assert.equal(copied, 1);
  assert.deepEqual(f.out, []);
});

test('plugin: never in Claude Code\'s way: a broken settings.json gives a message and exit 0', async () => {
  const { env, root } = tempHome();
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), '{oops');
  const f = pluginIo({ ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') });
  assert.equal(await run(['__plugin-start'], f.io), 0);
  assert.ok(f.out.length <= 1);
  assert.equal(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'), '{oops');
});

test('plugin files: valid JSON, the same name and version everywhere, and the hook runs __plugin-start', () => {
  const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const plugin = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const market = JSON.parse(readFileSync(join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const hooks = JSON.parse(readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'));
  assert.equal(plugin.name, 'claudekit');
  // The plugin files can't change while a plugin version is under review (from Dec 15), so npm may be
  // ahead of them: the plugin's version is never newer than the package, and the two manifests agree.
  const n = (v) => v.split('.').map(Number).reduce((a, x) => a * 1000 + x, 0);
  assert.ok(n(plugin.version) <= n(pkg.version), `plugin ${plugin.version} <= package ${pkg.version}`);
  assert.equal(market.plugins[0].name, 'claudekit');
  assert.equal(market.plugins[0].version, plugin.version);
  assert.equal(market.plugins[0].source, './');
  assert.ok(plugin.description.length <= 200, `description is ${plugin.description.length} characters`);
  assert.equal(plugin.description, market.plugins[0].description);
  const command = hooks.hooks.SessionStart[0].hooks[0].command;
  assert.equal(command, 'node "${CLAUDE_PLUGIN_ROOT}/bin/claudekit-terminal.js" __plugin-start');
  assert.equal(hooks.hooks.SessionStart[0].matcher, 'startup');
  assert.ok(existsSync(join(root, '.claude-plugin', 'icon.png')));
  // No email or other personal detail in the public manifests.
  assert.doesNotMatch(JSON.stringify([plugin, market]), /@[a-z0-9-]+\.[a-z]/i);
});

test('plugin: a failed first run still shows the usage-counts notice with the fix, and tries again a day later (3 times at most)', async () => {
  const { env, root } = tempHome();
  const penv = { ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') };
  const failing = () => {
    const f = pluginIo(penv);
    f.io.installApp = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
    return f;
  };
  let f = failing();
  assert.equal(await run(['__plugin-start'], f.io), 0);
  const message = JSON.parse(f.out[0]).systemMessage;
  assert.match(message, /^ClaudeKit couldn't set itself up\.\n/);
  assert.match(message, /sends anonymous usage counts/, 'the notice is shown, since counts start');
  assert.match(message, /couldn't write a file it needs \(EACCES: no permission\)/);
  assert.match(message, /\nTry in a terminal: npx claudekit-terminal setup\nStill stuck\? https:\/\/github\.com\/avishshah11\/claudekit-terminal\/issues$/);
  assert.equal(message.match(/Still stuck/g).length, 1);
  // The same day: quiet.
  f = failing();
  await run(['__plugin-start'], f.io);
  assert.deepEqual(f.out, []);
  // A day later: tried again; after 3 failures, no more.
  for (const day of [1, 2]) {
    f = failing();
    f.io.now = () => NOW + day * DAY + 1000;
    await run(['__plugin-start'], f.io);
    assert.equal(f.out.length, 1, `day ${day}`);
  }
  f = failing();
  f.io.now = () => NOW + 5 * DAY;
  await run(['__plugin-start'], f.io);
  assert.deepEqual(f.out, []);
});

test('plugin: a data folder it can\'t write never stops the message', async () => {
  const { env, root } = tempHome();
  writeFileSync(join(root, 'not-a-folder'), 'x');
  const f = pluginIo({ ...env, CLAUDE_PLUGIN_DATA: join(root, 'not-a-folder', 'd') });
  assert.equal(await run(['__plugin-start'], f.io), 0);
  assert.match(JSON.parse(f.out[0]).systemMessage, /^ClaudeKit is set up:.*\n.*\n.*sends anonymous usage counts/s);
});

test('plugin without CLAUDE_PLUGIN_DATA (older Claude Code): the marker lives with the plugin, so remove --all is respected', async () => {
  const { env, root } = tempHome();
  const pluginRoot = join(root, 'plugin-cache');
  mkdirSync(pluginRoot, { recursive: true });
  const penv = { ...env, CLAUDE_PLUGIN_ROOT: pluginRoot };
  await run(['__plugin-start'], pluginIo(penv).io);
  assert.ok(existsSync(join(pluginRoot, '.claudekit-setup.json')));
  const r = fakeIo(env, { now: NOW });
  r.io.ask = null;
  await run(['remove', '--all'], r.io);
  const f = pluginIo(penv);
  await run(['__plugin-start'], f.io);
  assert.deepEqual(f.out, []);
  assert.equal(existsSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json')) ? settingsOf(env).statusLine : undefined, undefined);
});

test('plugin: with alerts turned off before, the first-use message doesn\'t promise them', async () => {
  const { env, root } = tempHome();
  freeHome(env, { alerts: 'off', noticeShown: { telemetry: true, site: true } });
  const f = pluginIo({ ...env, CLAUDE_PLUGIN_DATA: join(root, 'd') });
  await run(['__plugin-start'], f.io);
  assert.match(JSON.parse(f.out[0]).systemMessage, /^ClaudeKit is set up: your limits show in the status line after Claude's first reply, on Claude Pro, Max or Ultra\. Its \/ck- commands start with your next Claude Code session\. Alerts are off \(on again: npx claudekit-terminal alerts on\)\./);
});
