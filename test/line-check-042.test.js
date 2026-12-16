// 0.4.2: setup runs the status line it wrote before it says it's set up (and says what to do when it
// didn't run); Ctrl+D is "no answer"; with nobody to ask, an existing status line is kept with
// ClaudeKit's below it; setup's last line; the first command after setup says so when the line has no
// reading yet; counts sent by a background job, a sent batch leaving only what it sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LINE_API,
  LINE_CHECK_FAILED,
  LINE_CHECK_MARK,
  LINE_MISSING,
  SETUP_LAST_LINE,
  shownDir,
  askLine,
  checkStatusLine,
  lineCheckFix,
  lineCheckOutput,
  lineFailKind,
  run,
  statusLineFor,
} from '../lib/cli.js';
import { flush, track } from '../lib/telemetry.js';
import { T0, fakeIo, freeHome, tempHome } from './helpers.js';

const NOW = T0 + 3_600_000;
const BIN = fileURLToPath(new URL('../bin/claudekit-terminal.js', import.meta.url));
const NPX = { run: 'npx -y claudekit-terminal', say: 'npx claudekit-terminal' };
const sent = (fetched) => fetched.filter((f) => f.url.endsWith('/v1/terminal/events')).flatMap((f) => f.body.events);
const sentWords = (fetched) => sent(fetched).map((e) => `${e.e}:${e.d ?? ''}`);
const settingsOf = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const terminalOf = (env) => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
const ok = { '/v1/terminal/events': { ok: true } };
const queued = (env) => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'events.json'), 'utf8')).map((e) => `${e.e}:${e.d ?? ''}`);
const withLimits = JSON.stringify({
  model: { display_name: 'Opus 5.5' },
  rate_limits: { five_hour: { used_percentage: 20, resets_at: Math.round((NOW + 7_200_000) / 1000) } },
});
// After a reply on an API key (or a Team or Enterprise seat): a prompt id and a cost, no rate_limits.
const apiKeyInput = JSON.stringify({ model: { display_name: 'Opus 5.5' }, prompt_id: 'p1', cost: { total_cost_usd: 0.04 }, context_window: { used_percentage: 12 } });
// Claude Code just opened, no reply yet: no prompt id, no cost, no limits (whatever the plan).
const openedInput = JSON.stringify({ model: { display_name: 'Opus 5.5' }, cost: { total_cost_usd: 0 }, context_window: { used_percentage: 0 } });
// A real shell needs PATH (and Windows its system folders) besides the test home.
const realEnv = (env) => ({ ...process.env, ...env, USERPROFILE: env.HOME });

function theirStatusLine(env, command = 'my-line --fancy') {
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command } }));
}

// ---------------------------------------------------------------- Ctrl+D and nobody to ask

function fakeStdin() {
  const stdin = new EventEmitter();
  stdin.readableEnded = false;
  stdin.destroyed = false;
  stdin.setEncoding = () => stdin;
  stdin.resume = () => stdin;
  stdin.pause = () => stdin;
  return stdin;
}
const sink = () => ({ text: '', write(t) { this.text += t; return true; } });

test('askLine: a typed line is the answer; end of input (Ctrl+D) or a closed stdin is null, never a hang', async () => {
  let stdin = fakeStdin();
  let answer = askLine('Go? ', { stdin, stdout: sink() });
  stdin.emit('data', ' n \n');
  assert.equal(await answer, 'n');
  assert.equal(stdin.listenerCount('end') + stdin.listenerCount('data'), 0, 'listeners removed');

  stdin = fakeStdin();
  answer = askLine('Go? ', { stdin, stdout: sink() });
  stdin.emit('end');
  assert.equal(await answer, null);

  stdin = fakeStdin();
  stdin.readableEnded = true;
  assert.equal(await askLine('Again? ', { stdin, stdout: sink() }), null);
});

test('Ctrl+D at the first question: nothing is set up, the help is shown', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env, { now: NOW });
  f.io.ask = async () => null;
  assert.equal(await run([], f.io), 0);
  assert.equal(existsSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json')), false);
  assert.match(f.text(), /ClaudeKit for the terminal/);
});

test('their own status line, nobody to ask (or Ctrl+D): kept, with ClaudeKit\'s below it; "n" still keeps theirs alone', async () => {
  for (const ask of [undefined, async () => null]) {
    const { env } = tempHome();
    freeHome(env);
    theirStatusLine(env);
    const f = fakeIo(env, { now: NOW });
    if (ask) f.io.ask = ask;
    assert.equal(await run(['setup'], f.io), 0);
    assert.match(settingsOf(env).statusLine.command, /claudekit-terminal statusline --chain$/);
    assert.match(f.text(), /✓ Status line in Claude Code, below yours/);
    assert.match(f.text(), new RegExp(`\\n${SETUP_LAST_LINE.replace(/[.:]/g, '\\$&')}$`));
  }
  const { env } = tempHome();
  freeHome(env);
  theirStatusLine(env);
  const f = fakeIo(env, { now: NOW });
  f.io.ask = async () => 'n';
  assert.equal(await run(['setup'], f.io), 0);
  assert.equal(settingsOf(env).statusLine.command, 'my-line --fancy');
  assert.doesNotMatch(f.text(), /Open Claude Code and send one message/);
  assert.equal(terminalOf(env).lineNotice, undefined, 'no "hasn\'t run yet" line for a line that isn\'t ours');
});

test('Ctrl+D at the Pro backup question: backup stays off', async () => {
  const { env } = tempHome();
  freeHome(env, { grandfatherUntil: '2027-01-31T23:59:59.000Z', noticeShown: { telemetry: true, grandfather: true } });
  const f = fakeIo(env, { now: NOW });
  const asked = [];
  f.io.ask = async (q) => (asked.push(q), null);
  assert.equal(await run(['setup'], f.io), 0);
  assert.ok(asked.some((q) => q.startsWith('Back up your chats')));
  assert.equal(settingsOf(env).hooks?.SessionEnd, undefined);
  assert.match(f.text(), /• Chat backup after every session is off/);
});

// ---------------------------------------------------------------- setup runs the status line once

test('check mode prints the line after the mark and saves nothing; no input is an error', () => {
  const out = lineCheckOutput(withLimits, NOW);
  assert.ok(out.startsWith(`${LINE_CHECK_MARK} `));
  assert.match(out, /5h 20%/);
  assert.throws(() => lineCheckOutput('', NOW), { code: 'CK_LINE_INPUT' });
});

test('the real check: our command through a shell passes and writes nothing; a missing file, no node or no mark fail', () => {
  const { env } = tempHome();
  const real = realEnv(env);
  assert.deepEqual(checkStatusLine(`node ${JSON.stringify(BIN)} statusline`, { env: real, now: NOW }), { ok: true });
  assert.equal(existsSync(env.CLAUDEKIT_HOME), false, 'check mode saves no reading, state or count');
  assert.deepEqual(checkStatusLine(`node ${JSON.stringify(BIN)} statusline --chain`, { env: real, now: NOW }), { ok: true });
  assert.deepEqual(checkStatusLine(`node ${JSON.stringify(join(env.HOME, 'gone', 'claudekit-terminal.js'))} statusline`, { env: real, now: NOW }), { ok: false, kind: 'other' });
  assert.deepEqual(checkStatusLine('nodexyz-not-installed statusline', { env: real, now: NOW }), { ok: false, kind: 'node' });
  assert.deepEqual(checkStatusLine('node -e "console.log(1)"', { env: real, now: NOW }), { ok: false, kind: 'other' });
});

test('how a failed run is read: timeout, no permission, node not found (sh, bash, cmd.exe)', () => {
  assert.deepEqual(checkStatusLine('x', { exec: () => ({ error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) }) }), { ok: false, kind: 'timeout' });
  assert.deepEqual(checkStatusLine('x', { exec: () => ({ error: Object.assign(new Error('p'), { code: 'EACCES' }) }) }), { ok: false, kind: 'perm' });
  assert.deepEqual(checkStatusLine('x', { exec: () => { throw new Error('boom'); } }), { ok: false, kind: 'other' });
  // Node 18: the shell's "not found" exits before reading the input, so EPIPE comes with the exit code.
  const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
  assert.deepEqual(checkStatusLine('x', { exec: () => ({ error: epipe, status: 127, stderr: 'sh: 1: x: not found' }) }), { ok: false, kind: 'node' });
  assert.deepEqual(checkStatusLine('x', { exec: () => ({ error: epipe, status: null }) }), { ok: false, kind: 'other' });
  assert.equal(lineFailKind({ status: 127, stderr: 'sh: node: not found' }), 'node');
  assert.equal(lineFailKind({ status: 9009, stderr: "'node' is not recognized as an internal or external command," }), 'node');
  assert.equal(lineFailKind({ status: 1, stderr: "'node' is not recognized as an internal or external command," }), 'node');
  assert.equal(lineFailKind({ status: 126, stderr: 'bash: /x: Permission denied' }), 'perm');
  assert.equal(lineFailKind({ status: 1, stderr: 'Error: Cannot find module' }), 'other');
  for (const kind of ['node', 'timeout', 'perm', 'other']) assert.match(lineCheckFix(kind, 'npx claudekit-terminal'), /npx claudekit-terminal setup/);
});

test('setup through npx runs the line from its own copy for real, then says it\'s set up', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(realEnv(env), { now: NOW });
  f.io.self = NPX;
  delete f.io.checkLine;
  assert.equal(await run(['setup'], f.io), 0);
  assert.match(f.text(), /^ClaudeKit is set up\.\n/);
  assert.ok(f.text().endsWith(`\n\n${SETUP_LAST_LINE}`));
  assert.equal(existsSync(join(env.CLAUDEKIT_HOME, 'usage.json')), false, 'the check saved no reading');
  assert.equal(terminalOf(env).lineSeen, undefined, 'the check doesn\'t count as the line having run');
});

test('a line that didn\'t run: setup says so with the fix, exits 1, and counts statusline_<kind>, not "done"', async () => {
  for (const kind of ['node', 'timeout', 'perm', 'other']) {
    const { env } = tempHome();
    freeHome(env);
    const f = fakeIo(env, { now: NOW, routes: ok });
    f.io.checkLine = () => ({ ok: false, kind });
    assert.equal(await run(['setup'], f.io), 1);
    const text = f.text();
    assert.ok(text.startsWith(`${LINE_CHECK_FAILED}\n${lineCheckFix(kind, 'claudekit-terminal', { env })}\n`), kind);
    assert.doesNotMatch(text, /ClaudeKit is set up\.|Open Claude Code and send one message/);
    assert.match(text, /Undo it all: claudekit-terminal remove/);
    const words = sentWords(f.fetched);
    assert.ok(words.includes(`setup_error:statusline_${kind}`), kind);
    assert.ok(words.includes('setup_step:failed'));
    assert.ok(!words.includes('setup:done'));
    assert.equal(terminalOf(env).lineNotice, undefined);
  }
});

test('the check runs exactly the command written into settings.json (chained too)', async () => {
  const { env } = tempHome();
  freeHome(env);
  theirStatusLine(env);
  const f = fakeIo(env, { now: NOW });
  const ran = [];
  f.io.checkLine = (command) => (ran.push(command), { ok: true });
  await run(['setup'], f.io);
  assert.deepEqual(ran, [settingsOf(env).statusLine.command]);
});

// ---------------------------------------------------------------- the first command after setup

test('next command after setup: "hasn\'t run yet" once if the line never ran; the API-key line if it ran without limits', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  let f = fakeIo(env, { now: NOW, routes: ok });
  await run(['week'], f.io);
  assert.deepEqual(f.err, [LINE_MISSING('claudekit-terminal')]);
  assert.ok(queued(env).includes('notice:line_missing'));
  f = fakeIo(env, { now: NOW });
  await run(['week'], f.io);
  assert.deepEqual(f.err, []);

  const api = tempHome().env;
  freeHome(api);
  await run(['setup'], fakeIo(api, { now: NOW }).io);
  statusLineFor(apiKeyInput, ['--no-color'], fakeIo(api, { now: NOW }).io);
  f = fakeIo(api, { now: NOW, routes: ok });
  await run(['usage'], f.io);
  assert.deepEqual(f.err, [LINE_API]);
  assert.equal(LINE_API, "Claude Code passes limits only on Claude Pro, Max and Ultra, so with an API key or a Team or Enterprise seat you'll see the model and context, not limits.");
  assert.ok(queued(api).includes('notice:line_api'));
});

test('Claude Code opened but no reply yet: nothing said, the note waits; a later reply with limits needs no note', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  statusLineFor(openedInput, ['--no-color'], fakeIo(env, { now: NOW }).io);
  assert.deepEqual(terminalOf(env).lineSeen, { at: new Date(NOW).toISOString(), reply: false, limits: false });
  let f = fakeIo(env, { now: NOW });
  await run(['week'], f.io);
  assert.deepEqual(f.err, [], 'a Pro user who hasn\'t sent a message yet is told nothing');
  assert.equal(terminalOf(env).lineNotice, 'due');
  statusLineFor(withLimits, ['--no-color'], fakeIo(env, { now: NOW + 60_000 }).io);
  assert.deepEqual(terminalOf(env).lineSeen, { at: new Date(NOW).toISOString(), reply: true, limits: true });
  f = fakeIo(env, { now: NOW + 60_000 });
  await run(['week'], f.io);
  assert.deepEqual(f.err, []);
  assert.equal(terminalOf(env).lineNotice, 'done');
});

test('Windows sees its real folders in the fix lines; macOS and Linux see ~', () => {
  const win = { HOME: 'C:\\Users\\you', CLAUDEKIT_HOME: 'C:\\Users\\you\\.claudekit' };
  assert.match(lineCheckFix('timeout', 'npx claudekit-terminal', { env: win, platform: 'win32' }), /scanning C:\\Users\\you\\\.claudekit\.$/);
  assert.match(lineCheckFix('perm', 'npx claudekit-terminal', { env: win, platform: 'win32' }), /own C:\\Users\\you\\\.claudekit, then/);
  // (Each platform's own separators: path.join on Windows would turn /Users/you into \\Users\\you.)
  const mac = { HOME: '/Users/you', CLAUDEKIT_HOME: '/Users/you/.claudekit' };
  assert.match(lineCheckFix('perm', 'npx claudekit-terminal', { env: mac, platform: 'darwin' }), /own ~\/\.claudekit, then/);
  assert.equal(shownDir('/opt/ck', mac, 'linux'), '/opt/ck');
});

test('a line that has shown limits says nothing; hooks and setup itself never use the note up', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const hook = fakeIo(env, { now: NOW, stdin: JSON.stringify({ error: 'other' }) });
  await run(['notify', '--hook'], hook.io);
  assert.deepEqual(hook.err, []);
  assert.equal(terminalOf(env).lineNotice, 'due');
  statusLineFor(apiKeyInput, ['--no-color'], fakeIo(env, { now: NOW }).io);
  statusLineFor(withLimits, ['--no-color'], fakeIo(env, { now: NOW + 1000 }).io);
  assert.equal(terminalOf(env).lineSeen.limits, true, 'limits seen later replace "no limits"');
  const f = fakeIo(env, { now: NOW });
  await run(['week'], f.io);
  assert.deepEqual(f.err, []);
  assert.equal(terminalOf(env).lineNotice, 'done');
});

test('the line notes that it ran once, not on every run', () => {
  const { env } = tempHome();
  freeHome(env);
  statusLineFor(withLimits, ['--no-color'], fakeIo(env, { now: NOW }).io);
  const first = terminalOf(env).lineSeen;
  statusLineFor(withLimits, ['--no-color'], fakeIo(env, { now: NOW + 60_000 }).io);
  assert.deepEqual(terminalOf(env).lineSeen, first);
});

// ---------------------------------------------------------------- counts

test('setup\'s counts go to a background job: nobody waits on the network', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env, { now: NOW, routes: ok });
  let jobs = 0;
  f.io.flushInBackground = () => { jobs += 1; };
  assert.equal(await run(['setup'], f.io), 0);
  assert.equal(jobs, 1);
  assert.equal(f.fetched.filter((x) => x.url.endsWith('/v1/terminal/events')).length, 0);
  for (const w of ['setup_step:settings', 'setup:done', 'command:setup']) assert.ok(queued(env).includes(w), w);
});

test('a sent batch leaves only what it sent: a count queued meanwhile stays; a refused send keeps all', async () => {
  const { env } = tempHome();
  freeHome(env);
  const state = terminalOf(env);
  track(env, state, 'command', 'usage', NOW);
  track(env, state, 'command', 'week', NOW);
  const queue = () => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'events.json'), 'utf8')).map((e) => e.d);
  assert.equal(await flush(env, state, '0.4.2', async () => ({ ok: false })), 0);
  assert.deepEqual(queue(), ['usage', 'week']);
  const answer = async () => {
    track(env, state, 'command', 'docs', NOW + 5000);
    return { ok: true };
  };
  assert.equal(await flush(env, state, '0.4.2', answer), 2);
  assert.deepEqual(queue(), ['docs']);
});
