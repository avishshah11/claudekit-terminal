import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseArgs, run, statusLineFor } from '../lib/cli.js';
import { saveState } from '../lib/state.js';
import { T0, fakeIo, grandfatherPro, tempHome, writeChat } from './helpers.js';

const NOW = T0 + 3_600_000; // fakeIo's clock: Dec 3 2026 11:00 UTC
const MIN = 60_000;

function usageState(env, { h = 62, w = 41, hits = [] } = {}) {
  const hr = NOW + 2 * 3_600_000;
  const wr = NOW + 3 * 86_400_000;
  const r = (min, p, used, week) => ({ t: NOW - min * MIN, s: 5, p, m: 'opus', h: used, hr, w: week, wr, c: 10 });
  saveState({ v: 1, readings: [r(40, 1, h - 20, w - 4), r(30, 2, h - 15, w - 3), r(20, 3, h - 10, w - 2), r(10, 4, h - 5, w - 1), r(0, 5, h, w)], hits }, env);
}

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['a', '--format', 'json', '--x', 'b', '--y=2', '-h'], ['format']), { words: ['a', 'b'], flags: { format: 'json', x: true, y: '2', help: true } });
});

test('help, version, docs and unknown commands', async () => {
  const { env } = tempHome();
  let f = fakeIo(env);
  assert.equal(await run([], f.io), 0);
  assert.match(f.text(), /npx claudekit-terminal setup/);
  f = fakeIo(env);
  assert.equal(await run(['--version'], f.io), 0);
  assert.match(f.text(), /^\d+\.\d+\.\d+$/);
  f = fakeIo(env);
  await run(['docs'], f.io);
  for (const word of ['/ck-handoff', 'backup     Pro', 'from the last 7 days', 'search', 'PRIVACY', 'out ~2:40 PM', 'telemetry off', 'activate <key>']) assert.ok(f.text().includes(word), word);
  f = fakeIo(env);
  assert.equal(await run(['nope'], f.io), 2);
  assert.match(f.err.join(''), /Unknown command "nope"/);
});

test('the status line records numbers and shows insights; piped stdin with no command is the status line', async () => {
  const { env } = tempHome();
  const input = (used, prompt) => JSON.stringify({
    session_id: 'abc', prompt_id: prompt, model: { id: 'claude-opus-5-5', display_name: 'Opus' },
    rate_limits: { five_hour: { used_percentage: used, resets_at: Math.floor((NOW + 2 * 3_600_000) / 1000) } },
  });
  const f = fakeIo(env);
  statusLineFor(input(40, 'p1'), ['--no-color'], f.io);
  const line = statusLineFor(input(43, 'p2'), ['--no-color'], f.io);
  assert.equal(line, 'Opus │ 5h 43% +3% · resets 1:00 PM');
  assert.ok(existsSync(join(env.CLAUDEKIT_HOME, 'usage.json')));
  const off = tempHome();
  statusLineFor(input(40, 'p1'), ['--no-history'], fakeIo(off.env).io);
  assert.ok(!existsSync(join(off.env.CLAUDEKIT_HOME, 'usage.json')));
  const piped = fakeIo(env, { stdin: input(44, 'p2') });
  assert.equal(await run(['--no-color'], piped.io), 0);
  assert.match(piped.text(), /^Opus │ 5h 44% \+4%/);
  assert.equal(statusLineFor('garbage', [], f.io), 'Claude');
});

test('setup and remove through the command line', async () => {
  const { env } = tempHome();
  let f = fakeIo(env);
  assert.equal(await run(['setup', '--packs', 'marketing'], f.io), 0);
  assert.match(f.text(), /✓ Status line in Claude Code: claudekit-terminal statusline/);
  assert.match(f.text(), /18 commands in Claude Code: \/ck-handoff, \/ck-optimize, \/ck-pin, \/ck-recall, plus 14 prompts/);
  f = fakeIo(env);
  assert.equal(await run(['setup', '--packs', 'cooking'], f.io), 1);
  assert.match(f.err.join(''), /No pack called "cooking"/);
  f = fakeIo(env);
  await run(['remove'], f.io);
  assert.match(f.text(), /18 \/ck- commands removed/);
});

test('usage, week and notify read the kept numbers', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  let f = fakeIo(env);
  await run(['usage'], f.io);
  assert.match(f.text(), /No usage numbers yet/);
  usageState(env, { hits: [{ k: '5h', at: NOW - 3 * 86_400_000, r: NOW - 2.9 * 86_400_000 }] });
  f = fakeIo(env);
  assert.equal(await run(['usage'], f.io), 0);
  const text = f.text();
  assert.match(text, /Session \(5h\)\s+62%\s+██████░░░░\s+resets Thu 1:00 PM \(in 2h\)/);
  assert.match(text, /At this pace: runs out ~12:16 PM · about 7 replies left on Opus/);
  assert.match(text, /Week\s+41%/);
  assert.match(text, /Last prompt\s+about 5% of your session \(Opus\)/);
  assert.match(text, /No limit hit\s+for 2 days/);
  f = fakeIo(env);
  await run(['week'], f.io);
  assert.match(f.text(), /Your Claude week \(Nov 27 – Dec 3\)/);
  assert.match(f.text(), /Days active\s+1 of 7/);
  assert.match(f.text(), /Limit hits\s+1/);
  f = fakeIo(env);
  await run(['notify'], f.io);
  assert.match(f.text(), /You're not at a limit \(5h 62%, week 41%\)/);
  assert.equal(f.notified.length, 0);
});

test('notify --wait waits for the reset in this terminal, then notifies', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  usageState(env, { h: 100 });
  const f = fakeIo(env);
  assert.equal(await run(['notify', '--wait'], f.io), 0);
  assert.match(f.out[0], /Claude is back Thu 1:00 PM \(in 2h\), when your 5-hour session resets/);
  assert.equal(f.slept.reduce((a, b) => a + b, 0), 2 * 3_600_000 + 30_000);
  assert.deepEqual(f.notified.map((n) => n.title), ['Claude is back']);
  const t = fakeIo(env);
  await run(['notify', '--test'], t.io);
  assert.equal(t.notified.length, 1);
});

test('search, map, export, reference and fork', async () => {
  const { env, root } = tempHome();
  grandfatherPro(env);
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout', turns: [['Fix the Stripe webhook', 'Fixed the secret.'], ['Add a test', 'Added.']] });
  let f = fakeIo(env);
  await run(['search', 'stripe'], f.io);
  assert.match(f.text(), /1 chat mentions "stripe"/);
  assert.match(f.text(), /claude --resume aaaa1111-x/);
  f = fakeIo(env);
  await run(['search', 'kubernetes'], f.io);
  assert.match(f.text(), /No chat mentions "kubernetes"/);
  f = fakeIo(env);
  await run(['map'], f.io);
  assert.match(f.text(), /Checkout \(2 prompts\)\n\n {2}1\. Fix the Stripe webhook/);
  f = fakeIo(env, { cwd: root });
  await run(['export', 'aaaa', '--turns', '2', '--format', 'txt'], f.io);
  const saved = readdirSync(root).find((name) => name.startsWith('claude-chat-'));
  assert.ok(saved, 'export writes a file in the current folder');
  assert.match(readFileSync(join(root, saved), 'utf8'), /You \(2\):\nAdd a test/);
  f = fakeIo(env);
  await run(['export', '--out', '-'], f.io);
  assert.match(f.text(), /^# Checkout/);
  f = fakeIo(env);
  await run(['reference', 'checkout'], f.io);
  assert.match(f.text(), /type @.+references\/aaaa1111-checkout\.md/);
  f = fakeIo(env);
  assert.equal(await run(['fork'], f.io), 0);
  assert.deepEqual(f.spawned[0].args, ['--resume', 'aaaa1111-x', '--fork-session']);
  f = fakeIo(env);
  await run(['fork', '--print'], f.io);
  assert.match(f.text(), /claude --resume aaaa1111-x --fork-session$/);
  f = fakeIo(env);
  assert.equal(await run(['map', 'zzzz-nothing'], f.io), 1);
  assert.match(f.err.join(''), /No chat matches/);
});

test('backup writes one Markdown file per chat, then only what changed; --auto adds the hook', async () => {
  const { env, root } = tempHome();
  grandfatherPro(env);
  writeChat(env, { id: 'aaaa1111-x', title: 'Checkout' });
  writeChat(env, { id: 'bbbb2222-x', title: 'Blog', folder: '-work-blog', cwd: '/work/blog' });
  const dir = join(root, 'backup');
  let f = fakeIo(env);
  await run(['backup', dir], f.io);
  assert.match(f.text(), /Backed up 2 new or changed chats/);
  assert.deepEqual(readdirSync(dir).sort(), ['.claudekit-backup.json', 'blog', 'shop']);
  assert.match(readdirSync(join(dir, 'shop'))[0], /^2026-12-03-checkout-aaaa1111\.md$/);
  f = fakeIo(env);
  await run(['backup', dir], f.io);
  assert.match(f.text(), /Backed up 0 new or changed chats .*\(2 in all/);
  f = fakeIo(env);
  await run(['backup', dir, '--quiet'], f.io);
  assert.equal(f.out.length, 0);
  f = fakeIo(env);
  await run(['backup', '--auto'], f.io);
  const settings = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.equal(settings.hooks.SessionEnd[0].hooks[0].command, 'claudekit-terminal backup --quiet');
  f = fakeIo(env);
  await run(['backup', '--auto', 'off'], f.io);
  assert.equal(JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).hooks, undefined);
});

test('prompts: list, add (args or stdin), show, remove, packs', async () => {
  const { env } = tempHome();
  let f = fakeIo(env);
  await run(['prompts'], f.io);
  assert.match(f.text(), /No \/ck- commands yet/);
  f = fakeIo(env);
  await run(['prompts', 'add', 'Weekly report', 'Summarize', 'this', 'week'], f.io);
  assert.match(f.text(), /Type \/ck-weekly-report in Claude Code/);
  f = fakeIo(env, { stdin: 'From a pipe\nline two' });
  await run(['prompts', 'add', 'Piped'], f.io);
  f = fakeIo(env);
  await run(['prompts', 'show', 'piped'], f.io);
  assert.match(f.text(), /^From a pipe\nline two/);
  f = fakeIo(env);
  await run(['prompts', 'pack', 'agents'], f.io);
  assert.match(f.text(), /Added 10 commands/);
  f = fakeIo(env);
  await run(['prompts', 'packs'], f.io);
  assert.match(f.text(), /agents\s+AI agent builders .* ✓ added/);
  f = fakeIo(env);
  await run(['prompts'], f.io);
  assert.match(f.text(), /Yours\n {2}\/ck-weekly-report\n {2}\/ck-piped/);
  f = fakeIo(env);
  await run(['prompts', 'remove', '/ck-weekly-report'], f.io);
  assert.match(f.text(), /Removed \/ck-weekly-report/);
  assert.ok(!existsSync(join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-weekly-report')));
  f = fakeIo(env);
  await run(['prompts', 'pack', 'agents', '--remove'], f.io);
  assert.match(f.text(), /Removed 10 prompts/);
  f = fakeIo(env);
  assert.equal(await run(['prompts', 'add', 'Empty'], f.io), 1);
});

test('pins, brief and tokens', async () => {
  const { env } = tempHome();
  grandfatherPro(env);
  let f = fakeIo(env);
  await run(['pins'], f.io);
  assert.match(f.text(), /No pins for shop yet/);
  f = fakeIo(env);
  await run(['pin', 'Use', 'the', 'v2', 'API'], f.io);
  f = fakeIo(env);
  await run(['pins'], f.io);
  assert.match(f.text(), /## Use the v2 API · Dec 3 11:00 AM\nUse the v2 API/);
  f = fakeIo(env);
  await run(['pins', '--all'], f.io);
  assert.match(f.text(), /shop\s+1 pin/);

  f = fakeIo(env);
  await run(['brief'], f.io);
  assert.match(f.text(), /No Handoff Brief yet/);
  const briefs = join(env.CLAUDEKIT_HOME, 'briefs');
  mkdirSync(briefs, { recursive: true });
  writeFileSync(join(briefs, 'shop-2026-12-03-1000.md'), '# Brief\nGoal: ship');
  writeFileSync(join(briefs, 'blog-2026-12-03-1200.md'), '# Other');
  f = fakeIo(env);
  await run(['brief'], f.io);
  assert.match(f.text(), /^# Brief\nGoal: ship/);
  f = fakeIo(env);
  await run(['brief', '--start'], f.io);
  assert.equal(f.spawned[0].cmd, 'claude');
  assert.match(f.spawned[0].args[0], /^Continue from this handoff brief:\n\n# Brief/);

  f = fakeIo(env, { stdin: 'hello world, this is a test' });
  await run(['tokens'], f.io);
  assert.match(f.text(), /^6 words · ≈\d+ tokens/);
  f = fakeIo(env);
  assert.equal(await run(['tokens'], f.io), 1);
});

test('the bare command offers setup when ClaudeKit is not set up yet (npx claudekit-terminal used to print help and stop)', async () => {
  const { env } = tempHome();
  // Yes (Enter) runs setup.
  let f = fakeIo(env);
  const asked = [];
  f.io.ask = async (q) => (asked.push(q), '');
  assert.equal(await run([], f.io), 0);
  assert.match(asked[0], /Set up ClaudeKit in Claude Code now\?.*\[Y\/n\]/);
  assert.match(f.text(), /ClaudeKit for the terminal is set up\./);
  const saved = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.match(saved.statusLine.command, /claudekit-terminal/);

  // Once set up, the bare command shows the help without asking.
  f = fakeIo(env);
  f.io.ask = async () => assert.fail('no question once set up');
  assert.equal(await run([], f.io), 0);
  assert.match(f.text(), /npx claudekit-terminal setup/);

  // "n" shows the help and changes nothing.
  const other = tempHome().env;
  f = fakeIo(other);
  f.io.ask = async () => 'n';
  assert.equal(await run([], f.io), 0);
  assert.match(f.text(), /npx claudekit-terminal setup/);
  assert.equal(existsSync(join(other.CLAUDE_CONFIG_DIR, 'settings.json')), false);
});
