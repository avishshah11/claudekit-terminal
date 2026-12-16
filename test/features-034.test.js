// 0.3.4: "Claude is back" you can
// walk away from, /ck-recall, and setup's instant report plus keeping your own status line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run, statusLineFor } from '../lib/cli.js';
import { backTime, fireMissedAlert, readAlert, waitForAlert, waiterAlive } from '../lib/alert.js';
import { saveState, emptyState } from '../lib/state.js';
import { fakeIo, freeHome, grandfatherPro, tempHome, writeChat, T0, markSetUp } from './helpers.js';

const NOW = T0 + 3_600_000;
const HOUR = 3_600_000;
const settings = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));

/** A kept reading: 5-hour use h% resetting in 2 hours, weekly w% resetting in 3 days. */
function reading(env, { h = 100, w = 40 } = {}) {
  const state = emptyState();
  state.readings.push({ t: NOW - 60_000, h, hr: NOW + 2 * HOUR, w, wr: NOW + 72 * HOUR, m: 'claude-opus-5-5' });
  saveState(state, env);
}

test('backTime: the later reset of the windows at their limit, else at 90% after a limit error', () => {
  const r = { h: 100, hr: NOW + 2 * HOUR, w: 100, wr: NOW + 72 * HOUR };
  assert.deepEqual(backTime(r, NOW), { at: NOW + 72 * HOUR + 30_000, names: ['5-hour session', 'weekly limit'] });
  assert.deepEqual(backTime({ ...r, w: 40 }, NOW), { at: NOW + 2 * HOUR + 30_000, names: ['5-hour session'] });
  assert.deepEqual(backTime({ ...r, h: 93, w: 40 }, NOW), { at: NOW + 2 * HOUR + 30_000, names: ['5-hour session'] });
  assert.equal(backTime({ ...r, h: 93, w: 40 }, NOW, { strict: true }), null);
  assert.equal(backTime({ ...r, h: 50, w: 40 }, NOW), null);
  // Claude Code said a limit stopped it, but the last reading lags: the busiest window's reset.
  assert.deepEqual(backTime({ ...r, h: 62, w: 40 }, NOW, { limitHit: true }), { at: NOW + 2 * HOUR + 30_000, names: ['5-hour session'] });
  assert.deepEqual(backTime({ ...r, h: 20, w: 85 }, NOW, { limitHit: true }), { at: NOW + 72 * HOUR + 30_000, names: ['weekly limit'] });
  assert.equal(backTime(null, NOW), null);
});

test('notify arms an alert that waits in the background, even with the terminal closed; --cancel stops it', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  reading(env);
  const f = fakeIo(env);
  let started = 0;
  f.io.startWaiter = () => (started += 1);
  assert.equal(await run(['notify'], f.io), 0);
  assert.match(f.text(), /Claude is back .* when your 5-hour session resets\. You'll get a notification then, even if you close this terminal\./);
  assert.equal(started, 1);
  assert.equal(readAlert(env).at, NOW + 2 * HOUR + 30_000);
  assert.equal(f.slept.length, 0);

  const c = fakeIo(env);
  assert.equal(await run(['notify', '--cancel'], c.io), 0);
  assert.match(c.text(), /Cancelled/);
  assert.equal(readAlert(env), null);
});

test('the waiter sleeps in steps, re-reads the alert, notifies once at the reset, and stops if cancelled', async () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW + 12 * 60_000, names: ['5-hour session'] }));
  let clock = NOW;
  const slept = [];
  const notified = [];
  const result = await waitForAlert({
    env,
    now: () => clock,
    sleep: async (ms) => { slept.push(ms); clock += ms; },
    notify: (title) => notified.push(title),
    pid: 4242,
  });
  assert.equal(result, 'fired');
  assert.deepEqual(slept, [300_000, 300_000, 120_000]);
  assert.deepEqual(notified, ['Claude is back']);
  assert.equal(existsSync(join(env.CLAUDEKIT_HOME, 'alert.json')), false);

  writeFileSync(join(env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW + 60 * 60_000, names: [] }));
  const cancelled = await waitForAlert({
    env,
    now: () => NOW,
    sleep: async () => { writeFileSync(join(env.CLAUDEKIT_HOME, 'alert.json'), 'gone'); },
    notify: () => notified.push('again'),
    pid: 4243,
  });
  assert.equal(cancelled, 'cancelled');
  assert.equal(notified.length, 1);
});

test('the StopFailure hook: a usage limit arms the alert for Pro, counts a Pro moment for Free (0.5.0: once the free one is used), ignores other errors', async () => {
  const pro = tempHome();
  grandfatherPro(pro.env);
  markSetUp(pro.env);
  reading(pro.env, { h: 96 });
  let started = 0;
  const p = fakeIo(pro.env, { stdin: JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 Too Many Requests' }) });
  p.io.startWaiter = () => (started += 1);
  assert.equal(await run(['notify', '--hook'], p.io), 0);
  assert.equal(p.text(), '');
  assert.equal(started, 1);
  assert.equal(readAlert(pro.env).at, NOW + 2 * HOUR + 30_000);

  const other = fakeIo(pro.env, { stdin: JSON.stringify({ error: 'server_error' }) });
  other.io.startWaiter = () => (started += 1);
  assert.equal(await run(['notify', '--hook'], other.io), 0);
  assert.equal(started, 1);

  const free = tempHome();
  // 0.5.0: the free "Claude is back" is used already, so this limit is a Pro moment.
  freeHome(free.env, { freeBack: { at: new Date(NOW - 3 * 86_400_000).toISOString() } });
  markSetUp(free.env);
  reading(free.env);
  const f = fakeIo(free.env, { stdin: JSON.stringify({ error: 'rate_limit' }) });
  f.io.startWaiter = () => assert.fail('free must not arm');
  assert.equal(await run(['notify', '--hook'], f.io), 0);
  assert.equal(readAlert(free.env), null);
  assert.match(readFileSync(join(free.env.CLAUDEKIT_HOME, 'events.json'), 'utf8'), /"notify_after_free"/);

  // Broken input never throws.
  assert.equal(await run(['notify', '--hook'], fakeIo(pro.env, { stdin: 'not json' }).io), 0);
});

test('a due alert with no waiter left fires from the next status line, without a bell', () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW - 60_000, names: [], pid: 999_999 }));
  const gone = () => { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; };
  assert.equal(waiterAlive({ pid: 999_999 }, gone), false);
  const notified = [];
  assert.equal(fireMissedAlert(env, { now: NOW, notify: (t) => notified.push(t), kill: gone }), true);
  assert.deepEqual(notified, ['Claude is back']);
  assert.equal(fireMissedAlert(env, { now: NOW, notify: (t) => notified.push(t), kill: gone }), false);
});

test('setup adds the StopFailure hook (in the background) and says what Pro gets; remove takes it out', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env);
  assert.equal(await run(['setup'], f.io), 0);
  const hook = settings(env).hooks.StopFailure[0].hooks[0];
  assert.deepEqual(hook, { type: 'command', command: 'claudekit-terminal notify --hook', async: true, timeout: 30 });
  assert.match(f.text(), /• "Claude is back" notification after you've left the terminal: free the first time a limit stops Claude, then ClaudeKit Pro \(claudekit-terminal pro\)/);
  // Again: still one.
  await run(['setup'], fakeIo(env).io);
  assert.equal(settings(env).hooks.StopFailure.length, 1);
  await run(['remove'], fakeIo(env).io);
  assert.equal(settings(env).hooks, undefined);

  const p = tempHome();
  grandfatherPro(p.env);
  const g = fakeIo(p.env);
  await run(['setup', '--no-alert'], g.io);
  assert.equal(settings(p.env).hooks, undefined);
});

test('setup keeps your own status line when you say yes, and shows ClaudeKit\'s below it', async () => {
  const { env } = tempHome();
  freeHome(env);
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo mine' } }));
  const f = fakeIo(env);
  const asked = [];
  f.io.ask = async (q) => (asked.push(q), '');
  assert.equal(await run(['setup'], f.io), 0);
  assert.match(asked[0], /You already have a status line \(echo mine\)\. Keep yours and add ClaudeKit's below it\? \[Y\/n\]/);
  assert.equal(settings(env).statusLine.command, 'claudekit-terminal statusline --chain');
  assert.match(f.text(), /✓ Status line in Claude Code, below yours/);

  // The line: theirs first, ClaudeKit's on the row below.
  const io = fakeIo(env).io;
  io.runStatusCommand = (command, input) => (command === 'echo mine' && input.includes('"model"') ? 'mine\n' : '');
  const line = statusLineFor(JSON.stringify({ model: { display_name: 'Opus 5.5' } }), ['--chain'], io);
  assert.equal(line.split('\n')[0], 'mine');
  assert.match(line.split('\n')[1], /Opus 5\.5/);
  // Theirs failing never hides ClaudeKit's.
  io.runStatusCommand = () => { throw new Error('boom'); };
  assert.match(statusLineFor(JSON.stringify({ model: { display_name: 'Opus 5.5' } }), ['--chain'], io), /^Opus 5\.5/);

  // Setup again keeps the chain without asking; remove puts theirs back alone.
  const again = fakeIo(env);
  again.io.ask = async () => assert.fail('no second question');
  await run(['setup'], again.io);
  assert.equal(settings(env).statusLine.command, 'claudekit-terminal statusline --chain');
  await run(['remove'], fakeIo(env).io);
  assert.deepEqual(settings(env).statusLine, { type: 'command', command: 'echo mine' });

  // "n" keeps theirs only, as before; with nobody to ask it's kept too and --chain is offered.
  const no = tempHome();
  freeHome(no.env);
  mkdirSync(no.env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(no.env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo mine' } }));
  const n = fakeIo(no.env);
  n.io.ask = async () => 'n';
  await run(['setup'], n.io);
  assert.equal(settings(no.env).statusLine.command, 'echo mine');
  assert.match(n.text(), /To show ClaudeKit's below yours: claudekit-terminal setup --chain/);
});

test('setup ends with an instant report from the chats already on this computer (no readings: chats only)', async () => {
  const { env } = tempHome();
  freeHome(env);
  writeChat(env, { id: 'a1', folder: '-work-shop' });
  writeChat(env, { id: 'b2', folder: '-work-api' });
  const f = fakeIo(env);
  assert.equal(await run(['setup'], f.io), 0);
  assert.match(f.text(), /\nOn this computer:\n  chats   2\n/);
  assert.doesNotMatch(f.text(), /5-hour|Your Claude week so far/);
  assert.match(f.text(), /\nOpen Claude Code and send one message: on Claude Pro, Max or Ultra, your limits appear at the bottom\.$/);
});

test('recall brings matching turns from past chats, leaves out the chat in progress, and never fails', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  writeChat(env, { id: 'old-1', folder: '-work-api', title: 'Auth bug', turns: [['Why does the auth redirect loop?', 'The cookie domain was wrong; set it to .example.com.'], ['Thanks', 'Anytime.']] });
  const f = fakeIo(env, { cwd: '/elsewhere' });
  assert.equal(await run(['recall', 'auth', 'redirect'], f.io), 0);
  const text = f.text();
  assert.match(text, /^ClaudeKit found 1 past chat that mention "auth redirect" \(all your chats\)\./);
  assert.match(text, /### 1\. Auth bug · .* · claude --resume old-1/);
  assert.match(text, /You: Why does the auth redirect loop\?/);
  assert.match(text, /Claude: The cookie domain was wrong/);

  const none = fakeIo(env, { cwd: '/elsewhere' });
  assert.equal(await run(['recall', 'kubernetes'], none.io), 0);
  assert.match(none.text(), /No past chat \(all your chats\) mentions "kubernetes"\./);
  const empty = fakeIo(env);
  assert.equal(await run(['recall'], empty.io), 0);
  assert.match(empty.text(), /Nothing to look for/);
});

test('/ck-recall runs ClaudeKit before Claude reads the prompt, pre-approved for that one command', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env).io);
  const skill = readFileSync(join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-recall', 'SKILL.md'), 'utf8');
  assert.match(skill, /\nallowed-tools: "Bash\(claudekit-terminal recall \*\)"\n/);
  assert.match(skill, /\n!`claudekit-terminal recall \$ARGUMENTS`\n/);
  assert.match(skill, /disable-model-invocation: true/);
});

test('setup asks Pro users once whether to back up after every session; Free isn\'t asked', async () => {
  const pro = tempHome();
  grandfatherPro(pro.env);
  const f = fakeIo(pro.env);
  const asked = [];
  f.io.ask = async (q) => (asked.push(q), 'y');
  assert.equal(await run(['setup'], f.io), 0);
  assert.match(asked[0], /Back up your chats after every session, so Claude Code's cleanup can't delete them/);
  assert.equal(settings(pro.env).hooks.SessionEnd[0].hooks[0].command, 'claudekit-terminal backup --quiet');
  assert.match(f.text(), /✓ Backs up your chats after every session/);
  // Already on: not asked again.
  const again = fakeIo(pro.env);
  again.io.ask = async () => assert.fail('asked twice');
  await run(['setup'], again.io);

  const free = tempHome();
  freeHome(free.env);
  const g = fakeIo(free.env);
  g.io.ask = async () => assert.fail('free is not asked');
  await run(['setup'], g.io);
  assert.equal(settings(free.env).hooks.SessionEnd, undefined);
});

test('brief --to codex starts Codex with the last Handoff Brief (Pro)', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  mkdirSync(join(env.CLAUDEKIT_HOME, 'briefs'), { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'briefs', 'shop-2026-12-04-1200.md'), '# Brief\nGoal: fix checkout');
  const f = fakeIo(env);
  assert.equal(await run(['brief', '--to', 'codex'], f.io), 0);
  assert.equal(f.spawned[0].cmd, 'codex');
  assert.match(f.spawned[0].args[0], /^Continue from this handoff brief\. It was written by Claude[\s\S]*Goal: fix checkout/);
  const other = fakeIo(env);
  assert.equal(await run(['brief', '--to', 'gemini'], other.io), 1);
  assert.match(other.err.join(''), /brief --to works with codex for now/);

  const free = tempHome();
  freeHome(free.env);
  mkdirSync(join(free.env.CLAUDEKIT_HOME, 'briefs'), { recursive: true });
  writeFileSync(join(free.env.CLAUDEKIT_HOME, 'briefs', 'shop-2026-12-04-1200.md'), '# Brief');
  const g = fakeIo(free.env);
  assert.equal(await run(['brief', '--to', 'codex'], g.io), 4);
  assert.equal(g.spawned.length, 0);
});

