// 0.4 #3 and #4: "Claude finished / needs you" alerts from Claude Code's Stop and Notification hooks
// (any terminal, Windows included; quiet mode), and the free 70% and 90% limit alerts from the
// status line. Plus the notifier each platform uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run, statusLineFor } from '../lib/cli.js';
import { alertMode, finishedAfterMs, hookAlert, lastPromptAt, projectName } from '../lib/hook-alerts.js';
import { dueLimitAlerts, limitAlertText } from '../lib/limit-alerts.js';
import { desktopNotify, notifierFor, windowsToastScript } from '../lib/notify.js';
import { T0, fakeIo, freeHome, grandfatherPro, markSetUp, tempHome } from './helpers.js';

const NOW = T0 + 3_600_000;
const DAY = 86_400_000;
const settingsOf = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const terminalOf = (env) => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));

// ---------------------------------------------------------------- the hook decision (pure)

const base = { mode: 'on', afterMs: 30_000, now: NOW, promptAt: NOW - 120_000, recent: [] };
const stop = (extra = {}) => ({ hook_event_name: 'Stop', session_id: 'sess-1', prompt_id: 'p-1', cwd: '/work/shop', stop_hook_active: false, background_tasks: [], session_crons: [], ...extra });
const note = (type, extra = {}) => ({ hook_event_name: 'Notification', session_id: 'sess-1', prompt_id: 'p-1', cwd: '/work/shop', message: 'x', notification_type: type, ...extra });

test('Stop: "Claude finished" with the project name, for replies that took a while', () => {
  const d = hookAlert(stop(), base);
  assert.equal(d.kind, 'finished');
  assert.equal(d.title, 'Claude finished');
  assert.equal(d.message, 'shop: your reply is ready.');
  assert.equal(d.recent.length, 1);
  // Quick replies you're watching don't ping you; 0 s alerts on every reply; unknown counts as long.
  assert.equal(hookAlert(stop(), { ...base, promptAt: NOW - 5_000 }).why, 'quick');
  assert.equal(hookAlert(stop(), { ...base, promptAt: NOW - 5_000, afterMs: 0 }).kind, 'finished');
  assert.equal(hookAlert(stop(), { ...base, promptAt: null }).kind, 'finished');
});

test('Stop: nothing while work carries on (stop hook, background tasks, scheduled wake-ups, subagents)', () => {
  assert.equal(hookAlert(stop({ stop_hook_active: true }), base).kind, null);
  assert.equal(hookAlert(stop({ background_tasks: [{ id: 't1' }] }), base).why, 'background');
  assert.equal(hookAlert(stop({ session_crons: [{ id: 'c1' }] }), base).why, 'scheduled');
  assert.equal(hookAlert(stop({ agent_id: 'a1' }), base).why, 'subagent');
});

test('Notification: "Claude needs you" for permissions and questions; others ignored', () => {
  for (const type of ['permission_prompt', 'elicitation_dialog', 'agent_needs_input']) {
    const d = hookAlert(note(type), base);
    assert.equal(d.kind, 'needs_you', type);
    assert.equal(d.title, 'Claude needs you');
    assert.equal(d.message, 'shop: Claude is waiting for your answer.');
  }
  for (const type of ['auth_success', 'agent_completed', 'computer_use_enter', 'quota_auto_resume_fired']) assert.equal(hookAlert(note(type), base).kind, null, type);
  // An older Claude Code without notification_type: read the message.
  assert.equal(hookAlert(note(undefined, { message: 'Claude needs your permission to use Bash' }), base).kind, 'needs_you');
  assert.equal(hookAlert(note(undefined, { message: 'Logged in' }), base).kind, null);
});

test('no double alerts: an idle minute after a "finished" alert stays quiet; bursts of permissions alert once', () => {
  const finished = hookAlert(stop(), base);
  assert.equal(hookAlert(note('idle_prompt'), { ...base, now: NOW + 60_000, recent: finished.recent }).why, 'already_alerted');
  // A quick reply (no alert), then a minute of waiting: that one alerts.
  assert.equal(hookAlert(note('idle_prompt', { prompt_id: 'p-2' }), { ...base, recent: finished.recent }).kind, 'needs_you');
  const first = hookAlert(note('permission_prompt'), base);
  assert.equal(hookAlert(note('permission_prompt'), { ...base, now: NOW + 5_000, recent: first.recent }).why, 'burst');
  assert.equal(hookAlert(note('permission_prompt'), { ...base, now: NOW + 25_000, recent: first.recent }).kind, 'needs_you');
  // Another chat is its own.
  assert.equal(hookAlert(note('permission_prompt', { session_id: 'sess-2' }), { ...base, now: NOW + 5_000, recent: first.recent }).kind, 'needs_you');
  // What's kept: short numbers and times, never ids, prompts or paths.
  const kept = JSON.stringify(first.recent);
  assert.doesNotMatch(kept, /sess-1|p-1|shop|work/);
});

test('only where someone is watching: the terminal and VS Code, never claude -p scripts, the SDK or CI', () => {
  for (const entrypoint of [undefined, '', 'cli', 'claude-vscode']) assert.equal(hookAlert(stop(), { ...base, entrypoint }).kind, 'finished', String(entrypoint));
  for (const entrypoint of ['sdk-cli', 'sdk-ts', 'sdk-py', 'claude-code-github-action', 'claude-desktop', 'mcp']) {
    assert.equal(hookAlert(stop(), { ...base, entrypoint }).why, 'unattended', entrypoint);
    assert.equal(hookAlert(note('permission_prompt'), { ...base, entrypoint }).kind, null, entrypoint);
  }
});

test('quiet mode and off: no finished or needs-you alerts; settings read safely', () => {
  assert.equal(hookAlert(stop(), { ...base, mode: 'quiet' }).kind, null);
  assert.equal(hookAlert(note('permission_prompt'), { ...base, mode: 'off' }).kind, null);
  assert.equal(alertMode({}), 'on');
  assert.equal(alertMode({ alerts: 'quiet' }), 'quiet');
  assert.equal(alertMode({ alerts: 'loud' }), 'on');
  assert.equal(finishedAfterMs({}), 30_000);
  assert.equal(finishedAfterMs({ alertsAfter: 0 }), 0);
  assert.equal(finishedAfterMs({ alertsAfter: -4 }), 30_000);
});

test('project names from Unix and Windows folders, cut to one clean line', () => {
  assert.equal(projectName('/work/shop'), 'shop');
  assert.equal(projectName('C:\\Users\\me\\code\\api\\'), 'api');
  assert.equal(projectName(''), 'Claude Code');
  assert.equal(projectName('/x/evil\nname\u001b[31m'), 'evil name [31m');
});

test('lastPromptAt: the last prompt you typed, skipping tool results, meta lines and commands', () => {
  const { root } = tempHome();
  const path = join(root, 'chat.jsonl');
  const lines = [
    { type: 'user', timestamp: '2026-12-03T10:00:00.000Z', message: { role: 'user', content: 'first' } },
    { type: 'assistant', timestamp: '2026-12-03T10:00:05.000Z', message: { content: [{ type: 'text', text: 'ok' }] } },
    { type: 'user', timestamp: '2026-12-03T10:01:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'second' }] } },
    { type: 'user', timestamp: '2026-12-03T10:01:30.000Z', toolUseResult: {}, message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'user', isMeta: true, timestamp: '2026-12-03T10:01:40.000Z', message: { content: 'meta' } },
    { type: 'user', timestamp: '2026-12-03T10:01:50.000Z', message: { content: '<local-command-stdout>x</local-command-stdout>' } },
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  assert.equal(lastPromptAt(path), Date.parse('2026-12-03T10:01:00.000Z'));
  assert.equal(lastPromptAt(join(root, 'missing.jsonl')), null);
  assert.equal(lastPromptAt('/etc/passwd'), null, 'only a transcript file');
  // A tail that starts mid-line still works.
  assert.equal(lastPromptAt(path, (p) => readFileSync(p, 'utf8').slice(40)), Date.parse('2026-12-03T10:01:00.000Z'));
});

// ---------------------------------------------------------------- the hook command, end to end

function stopInput(env, { promptAgoMs = 120_000 } = {}) {
  const transcript = join(env.HOME, 'chat.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date(NOW - promptAgoMs).toISOString(), message: { content: 'go' } })}\n`);
  return JSON.stringify({ hook_event_name: 'Stop', session_id: 's', prompt_id: 'p', transcript_path: transcript, cwd: '/work/shop', stop_hook_active: false, background_tasks: [], session_crons: [] });
}

test('alerts --hook: one desktop alert, no notices, no counts, always exit 0', async () => {
  const { env } = tempHome();
  freeHome(env);
  markSetUp(env);
  const f = fakeIo(env, { now: NOW, stdin: stopInput(env) });
  assert.equal(await run(['alerts', '--hook'], f.io), 0);
  assert.deepEqual(f.notified, [{ title: 'Claude finished', message: 'shop: your reply is ready.' }]);
  assert.deepEqual(f.out, []);
  assert.deepEqual(f.err, []);
  assert.equal(existsSync(join(env.CLAUDEKIT_HOME, 'events.json')), false, 'nothing queued per reply');
  // A quick reply: nothing.
  const quick = fakeIo(env, { now: NOW, stdin: stopInput(env, { promptAgoMs: 4_000 }) });
  assert.equal(await run(['alerts', '--hook'], quick.io), 0);
  assert.deepEqual(quick.notified, []);
  // From `claude -p` (CLAUDE_CODE_ENTRYPOINT=sdk-cli): nothing.
  const headless = fakeIo({ ...env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, { now: NOW, stdin: stopInput(env, { promptAgoMs: 600_000 }) });
  assert.equal(await run(['alerts', '--hook'], headless.io), 0);
  assert.deepEqual(headless.notified, []);
  // Garbage in: still 0, no alert.
  const bad = fakeIo(env, { now: NOW, stdin: 'not json' });
  assert.equal(await run(['alerts', '--hook'], bad.io), 0);
  assert.deepEqual(bad.notified, []);
  // A new terminal (no notice seen yet) never shows notices from a hook.
  const fresh = tempHome().env;
  markSetUp(fresh);
  const silent = fakeIo(fresh, { now: NOW, stdin: stopInput(fresh) });
  assert.equal(await run(['alerts', '--hook'], silent.io), 0);
  assert.deepEqual(silent.err, []);
  assert.equal(terminalOf(fresh).noticeShown.telemetry, undefined);
});

test('alerts on | quiet | off | after | test, and status', async () => {
  const { env } = tempHome();
  freeHome(env);
  markSetUp(env);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts'], f.io), 0);
  assert.match(f.text(), /^Alerts are on: "Claude finished" \(replies that take 30 s or more\), "Claude needs you", and 70% and 90% of a limit\./);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'quiet'], f.io), 0);
  assert.match(f.text(), /^Alerts are quiet: no "Claude finished" or "Claude needs you" alerts, no daily line and no Pro mentions until you turn them back on \(claudekit-terminal alerts on\)\. The 70% and 90% limit alerts and your one free "Claude is back" stay on\.$/);
  assert.equal(terminalOf(env).alerts, 'quiet');
  const hooked = fakeIo(env, { now: NOW, stdin: stopInput(env) });
  await run(['alerts', '--hook'], hooked.io);
  assert.deepEqual(hooked.notified, []);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'off'], f.io), 0);
  assert.match(f.text(), /^Alerts are off: no desktop alerts and no daily line from ClaudeKit, including your free "Claude is back" \(it stays unused until you turn alerts on\)\. The status line stays\. On again: claudekit-terminal alerts on$/);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'after', '0'], f.io), 0);
  assert.match(f.text(), /"Claude finished" alerts now come for every reply\./);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'after', 'soon'], f.io), 1);
  f = fakeIo(env, { now: NOW, cwd: '/work/api' });
  assert.equal(await run(['alerts', 'test'], f.io), 0);
  assert.deepEqual(f.notified, [{ title: 'Claude finished', message: 'api: your reply is ready.' }]);
  f = fakeIo(env, { now: NOW });
  assert.equal(await run(['alerts', 'loud'], f.io), 1);
});

test('setup adds the Stop and Notification hooks (background); alerts on adds them for an older setup; remove takes them out', async () => {
  const { env } = tempHome();
  freeHome(env);
  let f = fakeIo(env, { now: NOW });
  assert.equal(await run(['setup'], f.io), 0);
  for (const event of ['Stop', 'Notification']) {
    assert.deepEqual(settingsOf(env).hooks[event], [{ hooks: [{ type: 'command', command: 'claudekit-terminal alerts --hook', async: true, timeout: 30 }] }], event);
  }
  assert.match(f.text(), /✓ Desktop alerts when Claude finishes or needs you, and at 70% and 90% of a limit \(fewer: claudekit-terminal alerts quiet\)/);
  // An older (0.3) setup: no Stop hook. `alerts` says so; `alerts on` adds them.
  const s = settingsOf(env);
  delete s.hooks.Stop;
  delete s.hooks.Notification;
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(s));
  f = fakeIo(env, { now: NOW });
  await run(['alerts'], f.io);
  assert.match(f.text(), /The "Claude finished \/ needs you" hooks aren't in Claude Code yet\. Add them: claudekit-terminal alerts on/);
  f = fakeIo(env, { now: NOW });
  await run(['alerts', 'on'], f.io);
  assert.match(f.text(), /Added Claude Code's Stop and Notification hooks for them; they start with your next Claude Code session\./);
  assert.ok(settingsOf(env).hooks.Stop);
  // --no-alert: no hooks, and alerts off.
  const other = tempHome().env;
  freeHome(other);
  await run(['setup', '--no-alert'], fakeIo(other, { now: NOW }).io);
  assert.equal(settingsOf(other).hooks, undefined);
  assert.equal(terminalOf(other).alerts, 'off');
  await run(['remove'], fakeIo(env, { now: NOW }).io);
  assert.equal(settingsOf(env).hooks, undefined);
});

test('an update (__refresh) keeps the hooks people have: it never adds alerts to a 0.3 setup', async () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env, { now: NOW });
  f.io.self = { run: 'npx -y claudekit-terminal', say: 'npx claudekit-terminal' };
  f.io.installApp = (e) => mkdirSync(join(e.CLAUDEKIT_HOME, 'app'), { recursive: true });
  assert.equal(await run(['setup'], f.io), 0);
  const s = settingsOf(env);
  delete s.hooks.Stop;
  delete s.hooks.Notification;
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(s));
  await run(['__refresh'], f.io);
  assert.equal(settingsOf(env).hooks.Stop, undefined);
  assert.ok(settingsOf(env).hooks.StopFailure);
});

// ---------------------------------------------------------------- 70% and 90% (pure)

const reading = (h, w, extra = {}) => ({ t: NOW, h, hr: NOW + 2 * 3_600_000, w, wr: NOW + 3 * DAY, ...extra });

test('dueLimitAlerts: once per level per window; a jump sends only the higher; 100% sends none', () => {
  let r = dueLimitAlerts(reading(65, 30), {}, NOW);
  assert.deepEqual(r.due, []);
  assert.equal(r.changed, false);
  r = dueLimitAlerts(reading(71, 30), {}, NOW);
  assert.deepEqual(r.due.map((a) => `${a.key}:${a.level}`), ['5h:70']);
  const again = dueLimitAlerts(reading(75, 30), r.sent, NOW);
  assert.deepEqual(again.due, []);
  const ninety = dueLimitAlerts(reading(91, 30), r.sent, NOW);
  assert.deepEqual(ninety.due.map((a) => `${a.key}:${a.level}`), ['5h:90']);
  // Jump from nothing to 95%: only the 90% alert.
  assert.deepEqual(dueLimitAlerts(reading(95, 30), {}, NOW).due.map((a) => a.level), [90]);
  // A new window (another reset time) starts over.
  assert.deepEqual(dueLimitAlerts(reading(72, 30, { hr: NOW + 6 * 3_600_000 }), ninety.sent, NOW).due.map((a) => a.level), [70]);
  // At 100%: nothing to send, but counted as sent.
  const full = dueLimitAlerts(reading(100, 30), {}, NOW);
  assert.deepEqual(full.due, []);
  assert.equal(full.changed, true);
  // Weekly, too; both at once.
  assert.deepEqual(dueLimitAlerts(reading(80, 92), {}, NOW).due.map((a) => `${a.key}:${a.level}`), ['5h:70', 'week:90']);
  // Stale readings (reset passed) send nothing.
  assert.deepEqual(dueLimitAlerts(reading(80, 92, { hr: NOW - 1, wr: NOW - 1 }), {}, NOW).due, []);
});

test('limitAlertText: Marketing\'s copy; reply counts only with Pro; a run-out time only when known', () => {
  const f = { formatTime: (d) => `T${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`, formatWeekday: () => 'Thu' };
  const five = (level, used) => ({ key: '5h', level, used, reset: NOW + 2 * 3_600_000 });
  assert.deepEqual(limitAlertText(five(70, 71), { f, runsOutAt: NOW + 3_600_000 }), {
    title: 'Claude: 70% of your 5-hour limit used',
    message: "At your pace you'd run out around T12:00. It resets at T13:00.",
  });
  assert.equal(limitAlertText(five(70, 71), { f }).message, 'It resets at T13:00.');
  assert.equal(limitAlertText(five(70, 71), { f, runsOutAt: NOW + 5 * 3_600_000 }).message, 'It resets at T13:00.', 'a run-out after the reset is no run-out');
  assert.deepEqual(limitAlertText(five(90, 91), { f, repliesLeft: 4 }), {
    title: 'Claude: 90% of your 5-hour limit used',
    message: 'About 4 replies left at your pace. Type /ck-handoff to save your context.',
  });
  assert.equal(limitAlertText(five(90, 91), { f, repliesLeft: 1 }).message, 'About 1 reply left at your pace. Type /ck-handoff to save your context.');
  assert.equal(limitAlertText(five(90, 91), { f }).message, 'It resets at T13:00. Type /ck-handoff to save your context.');
  assert.equal(limitAlertText(five(90, 91), { f, handoff: false }).message, 'It resets at T13:00.');
  assert.deepEqual(limitAlertText({ key: 'week', level: 90, used: 91.4, reset: NOW + DAY }, { f }), {
    title: 'Claude: 90% of your weekly limit used',
    message: 'About 9% left until Thu T11:00.',
  });
});

// ---------------------------------------------------------------- 70% and 90% from the status line

function lineInput(five, week = 20) {
  return JSON.stringify({
    model: { display_name: 'Opus 5.5' },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.round((NOW + 2 * 3_600_000) / 1000) },
      seven_day: { used_percentage: week, resets_at: Math.round((NOW + 3 * DAY) / 1000) },
    },
  });
}

test('the status line sends the 70% alert once, then the 90% one; quiet keeps them, off stops them', () => {
  const { env } = tempHome();
  freeHome(env);
  const f = fakeIo(env, { now: NOW });
  f.io.quietNotify = (title, message) => f.notified.push({ title, message });
  statusLineFor(lineInput(50), [], f.io);
  assert.deepEqual(f.notified, []);
  statusLineFor(lineInput(72), [], f.io);
  statusLineFor(lineInput(74), [], f.io);
  assert.deepEqual(f.notified.map((n) => n.title), ['Claude: 70% of your 5-hour limit used']);
  statusLineFor(lineInput(91), [], f.io);
  assert.deepEqual(f.notified.map((n) => n.title), ['Claude: 70% of your 5-hour limit used', 'Claude: 90% of your 5-hour limit used']);
  // Free: no reply count in the 90% alert.
  assert.match(f.notified[1].message, /^It resets at /);
  const queued = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'events.json'), 'utf8')).map((e) => `${e.e}:${e.d}`);
  assert.ok(queued.includes('alert:limit_70') && queued.includes('alert:limit_90'));

  const quiet = tempHome().env;
  freeHome(quiet, { alerts: 'quiet' });
  const q = fakeIo(quiet, { now: NOW });
  q.io.quietNotify = (title) => q.notified.push(title);
  statusLineFor(lineInput(20, 71), [], q.io);
  assert.deepEqual(q.notified, ['Claude: 70% of your weekly limit used']);

  const off = tempHome().env;
  freeHome(off, { alerts: 'off' });
  const o = fakeIo(off, { now: NOW });
  o.io.quietNotify = (title) => o.notified.push(title);
  statusLineFor(lineInput(95, 95), [], o.io);
  assert.deepEqual(o.notified, []);
});

test('Pro gets the reply count in the 90% alert when there is one', () => {
  const { env } = tempHome();
  grandfatherPro(env);
  const f = fakeIo(env, { now: NOW });
  f.io.quietNotify = (title, message) => f.notified.push({ title, message });
  statusLineFor(lineInput(92), [], f.io);
  // No prompt history yet: no count to give, so the reset time.
  assert.match(f.notified[0].message, /^It resets at /);
});

// ---------------------------------------------------------------- the notifier

test('notifierFor: osascript on macOS, a PowerShell toast on Windows, notify-send on Linux', () => {
  const [mac, macArgs] = notifierFor('darwin', 'Claude finished', 'shop: your "reply" is ready.\\');
  assert.equal(mac, 'osascript');
  assert.equal(macArgs[1], 'display notification "shop: your \\"reply\\" is ready.\\\\" with title "Claude finished"');
  const [win, winArgs] = notifierFor('win32', "Claude's", "it's ready");
  assert.equal(win, 'powershell.exe');
  assert.deepEqual(winArgs.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  assert.match(winArgs[5], /CreateTextNode\('Claude''s'\)/);
  assert.match(winArgs[5], /CreateTextNode\('it''s ready'\)/);
  assert.deepEqual(notifierFor('linux', 'a', 'b'), ['notify-send', ['--app-name=ClaudeKit', 'a', 'b']]);
  assert.equal(notifierFor('aix', 'a', 'b'), null);
  // Control characters never reach the notifier.
  assert.doesNotMatch(notifierFor('linux', 'a\nb', 'c\u001bd')[1].join(' '), /[\n\u001b]/);
});

test('desktopNotify waits for the notifier, or starts it on its own (detached) for the status line', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => (calls.push({ cmd, opts }), setImmediate(() => cb(null)));
  assert.equal(await desktopNotify('t', 'm', { platform: 'linux', execFile }), true);
  assert.equal(calls[0].cmd, 'notify-send');
  assert.equal(calls[0].opts.windowsHide, true);
  const spawned = [];
  const spawn = (cmd, args, opts) => (spawned.push(opts), { unref: () => spawned.push('unref') });
  assert.equal(await desktopNotify('t', 'm', { platform: 'darwin', detached: true, spawn }), true);
  assert.deepEqual(spawned, [{ detached: true, stdio: 'ignore', windowsHide: true }, 'unref']);
  assert.equal(await desktopNotify('t', 'm', { platform: 'aix' }), false);
  const failing = (cmd, args, opts, cb) => setImmediate(() => cb(new Error('missing')));
  assert.equal(await desktopNotify('t', 'm', { platform: 'linux', execFile: failing }), false);
});

// Windows only (the windows-latest CI job): the toast script runs in Windows PowerShell without an error.
test('Windows: the toast script runs in Windows PowerShell', { skip: process.platform !== 'win32' }, () => {
  const script = windowsToastScript('ClaudeKit test', "CI's toast check");
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdio: 'pipe', timeout: 60_000 });
});

test('0.3 setups that updated themselves hear about the new alerts once: in a command, and for an hour on the status line', async () => {
  const { env } = tempHome();
  freeHome(env, { noticeShown: { telemetry: true, site: true } });
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const s = settingsOf(env);
  delete s.hooks.Stop;
  delete s.hooks.Notification;
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(s));
  const t = terminalOf(env);
  t.noticeShown = { telemetry: true, site: true };
  writeFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), JSON.stringify(t));
  // A hook never uses it up.
  const hook = fakeIo(env, { now: NOW, stdin: JSON.stringify({ error: 'other' }) });
  await run(['notify', '--hook'], hook.io);
  assert.deepEqual(hook.err, []);
  // The status line: for its first hour.
  const lio = fakeIo(env, { now: NOW }).io;
  const NEWS = 'New in 0.4: a desktop alert when Claude finishes or needs you. Turn it on: claudekit-terminal alerts on';
  assert.ok(statusLineFor(lineInput(20), ['--no-color', '--line', 'full'], lio).endsWith(NEWS));
  const later = fakeIo(env, { now: NOW + 30 * 60_000 }).io;
  assert.ok(statusLineFor(lineInput(20), ['--no-color', '--line', 'full'], later).endsWith(NEWS));
  const gone = fakeIo(env, { now: NOW + 61 * 60_000 }).io;
  assert.ok(!statusLineFor(lineInput(20), ['--no-color', '--line', 'full'], gone).includes('New in 0.4'));
  // A command: once.
  let f = fakeIo(env, { now: NOW });
  await run(['week'], f.io);
  assert.deepEqual(f.err, [NEWS]);
  f = fakeIo(env, { now: NOW });
  await run(['week'], f.io);
  assert.deepEqual(f.err, []);
  // Set up with 0.4 (hooks there): never shown.
  const fresh = tempHome().env;
  freeHome(fresh, { noticeShown: { telemetry: true, site: true } });
  await run(['setup'], fakeIo(fresh, { now: NOW }).io);
  // (The status line has run, so 0.4.2's "hasn't run yet" line has nothing to say.)
  statusLineFor(lineInput(20), ['--no-color'], fakeIo(fresh, { now: NOW }).io);
  const ff = fakeIo(fresh, { now: NOW });
  await run(['week'], ff.io);
  assert.deepEqual(ff.err, []);
  assert.ok(!statusLineFor(lineInput(20), ['--no-color', '--line', 'full'], fakeIo(fresh, { now: NOW }).io).includes('New in 0.4'));
});

test('removed in this session: the hooks Claude Code still holds do nothing and write nothing', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup'], fakeIo(env, { now: NOW }).io);
  const r = fakeIo(env, { now: NOW });
  r.io.ask = null;
  await run(['remove', '--all'], r.io);
  assert.equal(existsSync(env.CLAUDEKIT_HOME), false);
  const f = fakeIo(env, { now: NOW, stdin: stopInput(env) });
  assert.equal(await run(['alerts', '--hook'], f.io), 0);
  const n = fakeIo(env, { now: NOW, stdin: JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit' }) });
  assert.equal(await run(['notify', '--hook'], n.io), 0);
  assert.deepEqual(f.notified, []);
  assert.equal(existsSync(env.CLAUDEKIT_HOME), false, '~/.claudekit stays deleted');
});

test('setup after setup --no-alert turns alerts back on; an explicit `alerts off` stays off, and setup says so', async () => {
  const { env } = tempHome();
  freeHome(env);
  await run(['setup', '--no-alert'], fakeIo(env, { now: NOW }).io);
  assert.equal(terminalOf(env).alerts, 'off');
  let f = fakeIo(env, { now: NOW });
  await run(['setup'], f.io);
  assert.equal(terminalOf(env).alerts, 'on');
  assert.match(f.text(), /✓ Desktop alerts when Claude finishes/);
  await run(['alerts', 'off'], fakeIo(env, { now: NOW }).io);
  f = fakeIo(env, { now: NOW });
  await run(['setup'], f.io);
  assert.equal(terminalOf(env).alerts, 'off');
  assert.match(f.text(), /• Desktop alerts are off \(on again: claudekit-terminal alerts on\)/);
  assert.doesNotMatch(f.text(), /✓ Desktop alerts/);
});

test('Windows toast: curly quotes in a project name never end the PowerShell string', () => {
  const script = windowsToastScript('Claude finished', 'Bob’s app: your reply is ready.');
  assert.match(script, /CreateTextNode\('Bob''s app: your reply is ready\.'\)/);
  assert.doesNotMatch(script, /[‘’‚‛]/);
});

test('the detached notifier never leaves an unhandled error (no notify-send installed)', async () => {
  const handlers = {};
  const spawn = () => ({ on: (event, fn) => (handlers[event] = fn), unref: () => {} });
  assert.equal(await desktopNotify('t', 'm', { platform: 'linux', detached: true, spawn }), true);
  assert.equal(typeof handlers.error, 'function');
  handlers.error(Object.assign(new Error('spawn notify-send ENOENT'), { code: 'ENOENT' }));
});
