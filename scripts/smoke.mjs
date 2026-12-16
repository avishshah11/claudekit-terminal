#!/usr/bin/env node
// A real run of claudekit-terminal on this computer, through the same commands Claude Code runs:
// setup in a scratch home, the status line command from settings.json (with COLUMNS, as Claude Code
// passes it), the Stop and Notification hooks with Claude Code's JSON, a real desktop notification,
// `line`, `alerts` and remove. No Claude Code and no login needed; nothing reaches production
// (CLAUDEKIT_API points at a dead local address). Used by the windows-latest CI job, and by hand on
// macOS and Linux:   node scripts/smoke.mjs   (KEEP=1 keeps the scratch folder)

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const bin = join(root, 'bin', 'claudekit-terminal.js');
const home = mkdtempSync(join(tmpdir(), 'ck-smoke-'));
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  CLAUDEKIT_HOME: join(home, '.claudekit'),
  CLAUDEKIT_API: 'http://127.0.0.1:9',
  CLAUDEKIT_NO_UPDATE: '1',
  // As the Claude Code CLI sets it for its hooks (alerts are only for people at a terminal or in VS Code).
  CLAUDE_CODE_ENTRYPOINT: 'cli',
};
delete env.CI; // counts are queued (never sent: the API address is dead), so the queue can be checked
let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures += 1;
};
const cli = (args, input = '') => execFileSync(process.execPath, [bin, ...args], { env, input, encoding: 'utf8', timeout: 60_000 });
const settings = () => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const terminal = () => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
// Run a command from settings.json the way Claude Code does: through a shell, JSON on stdin.
const shells = [{ name: 'default shell' }];
if (process.platform === 'win32') {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (existsSync(bash)) shells.push({ name: 'Git Bash', shell: bash });
}
const viaShell = (command, input, extraEnv = {}, shell) => execSync(command, { env: { ...env, ...extraEnv }, input, encoding: 'utf8', timeout: 60_000, shell: shell?.shell, windowsHide: true });

console.log(`claudekit-terminal smoke run on ${process.platform}, Node ${process.versions.node}, in ${home}`);
try {
  // 1. Setup, as through npx (its own copy in ~/.claudekit/app).
  const setupOut = cli(['setup', '--app', '--ref', 'readme']);
  // 0.4.2: setup ran the status line it wrote (through this platform's shell) before saying so.
  check(/^ClaudeKit is set up\./.test(setupOut), 'setup ran its status line and prints "ClaudeKit is set up."');
  check(/\nOpen Claude Code and send one message: on Claude Pro, Max or Ultra, your limits appear at the bottom\.\n?$/.test(setupOut), 'setup ends with what to do next');
  const s = settings();
  check(/claudekit-terminal\.js" statusline$/.test(s.statusLine?.command ?? ''), 'status line points at setup\'s own copy');
  check(['StopFailure', 'Stop', 'Notification'].every((e) => s.hooks?.[e]?.[0]?.hooks?.[0]?.async === true), 'StopFailure, Stop and Notification hooks, in the background');
  // 0.5.0: the daily line's SessionStart hook waits for it (it shows its line), and Claude Code stops it after 5 s.
  const daily = s.hooks?.SessionStart?.[0]?.hooks?.[0];
  check(Boolean(daily) && daily.async === undefined && daily.timeout === 5 && /__since --hook$/.test(daily.command), 'SessionStart hook for the daily line (5 s, not in the background)');
  check(existsSync(join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-handoff', 'SKILL.md')), '/ck-handoff installed');

  const now = Date.now();
  const line = (five, week) => JSON.stringify({
    session_id: 'smoke-session', prompt_id: 'smoke-prompt',
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    context_window: { used_percentage: 45 },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.round((now + 2 * 3_600_000) / 1000) },
      seven_day: { used_percentage: week, resets_at: Math.round((now + 3 * 86_400_000) / 1000) },
    },
  });

  // 2. The status line, through each shell, wide and narrow; and setup's check mode (0.4.2) through each.
  for (const shell of shells) {
    const checked = viaShell(s.statusLine.command, line(10, 10), { CLAUDEKIT_LINE_CHECK: '1' }, shell);
    check(checked.startsWith('claudekit-line-ok '), `setup's check mode (${shell.name}): ${checked.trim()}`);
    const wide = viaShell(s.statusLine.command, line(62, 41), { COLUMNS: '200', NO_COLOR: '1' }, shell).trim();
    check(/^Opus 5\.5 · ctx 45% │ 5h 62% · resets .+ │ week 41% · .+/.test(wide), `status line (${shell.name}, 200 columns): ${wide}`);
    const narrow = viaShell(s.statusLine.command, line(62, 41), { COLUMNS: '50', NO_COLOR: '1' }, shell).trim();
    check([...narrow].length <= 47 && /5h 62%/.test(narrow) && /week 41%/.test(narrow), `compact fits 50 columns (${shell.name}): ${narrow}`);
  }
  cli(['line', 'limits']);
  const limits = viaShell(s.statusLine.command, line(62, 41), { COLUMNS: '200', NO_COLOR: '1' }).trim();
  check(/^5h 62%/.test(limits) && !/Opus/.test(limits), `line limits: ${limits}`);
  cli(['line', 'compact']);

  // 3. 72% of the 5-hour limit: the free 70% alert (a real notification, started on its own).
  viaShell(s.statusLine.command, line(72, 41), { COLUMNS: '200' });
  check(terminal().limitAlerts?.['5h']?.level === 70, '70% alert sent once (terminal.json remembers the window)');

  // 4. The Stop hook with Claude Code's JSON: a real "Claude finished" notification.
  const transcript = join(home, 'chat.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', timestamp: new Date(now - 120_000).toISOString(), message: { content: 'build it' } })}\n`);
  const stopCommand = s.hooks.Stop[0].hooks[0].command;
  const stopOut = viaShell(stopCommand, JSON.stringify({ hook_event_name: 'Stop', session_id: 'smoke-session', prompt_id: 'smoke-prompt', transcript_path: transcript, cwd: join(home, 'shop'), stop_hook_active: false, background_tasks: [], session_crons: [] }));
  check(stopOut.trim() === '', 'Stop hook prints nothing');
  const recent = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'alerts.json'), 'utf8')).recent;
  check(recent.length === 1 && recent[0].kind === 'finished', '"Claude finished" alert sent');

  // 5. The Notification hook: a permission prompt.
  const noteCommand = s.hooks.Notification[0].hooks[0].command;
  viaShell(noteCommand, JSON.stringify({ hook_event_name: 'Notification', session_id: 'smoke-session', prompt_id: 'smoke-prompt-2', cwd: join(home, 'shop'), message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' }));
  const after = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'alerts.json'), 'utf8')).recent;
  check(after.at(-1)?.kind === 'needs_you', '"Claude needs you" alert sent');

  // 5b. 0.5.0: the daily line, through each shell (cmd, PowerShell and Git Bash on Windows), timed: Claude Code
  // waits for it at every session start. Nothing on the setup day; the next day, one line for you as JSON
  // (the first ever names its off switch); then nothing at later sessions that day. Then `where`.
  const sessionStart = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' });
  const timed = (shell) => {
    const started = Date.now();
    const out = viaShell(daily.command, sessionStart, {}, shell);
    return { out, ms: Date.now() - started };
  };
  for (const shell of shells) {
    const quiet = timed(shell);
    check(quiet.out.trim() === '', `daily line: nothing on the setup day (${shell.name}, ${quiet.ms} ms)`);
  }
  const ago = (days) => {
    const d = new Date(now - days * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  writeFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), JSON.stringify({ ...terminal(), setupDay: ago(2), dailyFrom: ago(2) }));
  const usagePath = join(env.CLAUDEKIT_HOME, 'usage.json');
  const usage = JSON.parse(readFileSync(usagePath, 'utf8'));
  const wr = usage.readings.at(-1).wr;
  const y = new Date(now - 86_400_000);
  const yAt = (hour) => new Date(y.getFullYear(), y.getMonth(), y.getDate(), hour).getTime();
  usage.readings.unshift({ t: yAt(10), s: 1, p: 1, m: 'opus', h: 10, hr: yAt(13), w: 30, wr, c: 5 }, { t: yAt(15), s: 1, p: 2, m: 'opus', h: 30, hr: yAt(18), w: 36, wr, c: 9 });
  writeFileSync(usagePath, JSON.stringify(usage));
  const timings = [];
  shells.forEach((shell, i) => {
    // Each shell gets the day's first session: forget that today's line was shown.
    const { sinceDay, ...rest } = terminal();
    writeFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), JSON.stringify(rest));
    const shown = timed(shell);
    let message = '';
    try {
      message = JSON.parse(shown.out).systemMessage ?? '';
    } catch {
      message = '';
    }
    const off = / \(off: .+ alerts quiet\)$/.test(message);
    check(/^ClaudeKit · yesterday: about 6% of your week · 41% used so far · /.test(message) && off === (i === 0), `daily line (${shell.name}, ${shown.ms} ms): ${message || shown.out.trim()}`);
    const later = timed(shell);
    check(later.out.trim() === '', `daily line: nothing at a later session that day (${shell.name}, ${later.ms} ms)`);
    timings.push(`${shell.name} ${shown.ms}/${later.ms} ms`);
  });
  console.log(`daily hook timings (line shown / later session): ${timings.join(' · ')}`);
  check(timings.every((t) => Number(t.match(/(\d+)\/(\d+) ms$/).slice(1).sort((a, b) => b - a)[0]) < 4000), 'daily hook well under Claude Code\'s 5 s cap in every shell');
  const where = cli(['where']);
  check(/^Where your week went · week to .+ · 41% used so far\n/.test(where), `where: ${where.split('\n')[0]}`);

  // 6. A notification shown and waited for (the toast on Windows).
  const test = cli(['alerts', 'test']);
  check(/^Sent a test alert\./.test(test), 'alerts test');
  cli(['alerts', 'quiet']);
  check(terminal().alerts === 'quiet', 'alerts quiet');

  // 7. What was counted: allow-listed words only.
  const queued = JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'events.json'), 'utf8')).map((e) => `${e.e}:${e.d ?? ''}`);
  for (const word of ['ref:readme', 'setup:done', 'setup_step:finished', 'alert:limit_70', 'notice:since_yesterday', 'command:where']) check(queued.includes(word), `counted ${word}`);
  check(!JSON.stringify(queued).includes(home), 'no paths in the counts');

  // 8. Remove, with a reason given as a flag (no terminal to ask at).
  const removed = cli(['remove', '--reason', 'other']);
  check(/is removed/.test(removed), 'remove');
  const left = settings();
  check(!left.statusLine && !left.hooks, 'settings.json is back to empty');
} catch (error) {
  failures += 1;
  console.log(`FAIL ${error.message}`);
  if (error.stdout) console.log(String(error.stdout));
  if (error.stderr) console.log(String(error.stderr));
} finally {
  if (!process.env.KEEP) rmSync(home, { recursive: true, force: true });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
