// 0.5.0: `where` (where your week went), the once-a-day "since yesterday" line, and "Claude is back"
// free once at a free user's first limit, with the weekly Pro mention and the switches that stop them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { run, statusLineFor } from '../lib/cli.js';
import { readAlert } from '../lib/alert.js';
import { shortHash } from '../lib/insights.js';
import { addReading, emptyState, loadState, localDay, saveState } from '../lib/state.js';
import { makeFormatters } from '../lib/format.js';
import { chatSummary, entrypointKind } from '../lib/transcripts.js';
import { aboutShare, formatTokens, sinceYesterdayLine, weekMoves, weekPeaks, whereLines, yesterdayMove } from '../lib/where.js';
import { fakeIo, freeHome, grandfatherPro, markSetUp, tempHome, writeChat, T0 } from './helpers.js';

const NOW = T0 + 3_600_000; // Thu Dec 3 2026, 11:00 UTC
const TODAY = localDay(NOW); // this computer's day (setupDay, dailyFrom and sinceDay use it)
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WR = Date.UTC(2026, 11, 5, 9, 0); // the week resets Sat Dec 5, 9:00 AM UTC
const f = makeFormatters({ locale: 'en-US', timeZone: 'UTC' });
const at = (day, h, m = 0) => Date.UTC(2026, 11, day, h, m);
const terminalOf = (env) => JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8'));
const allEvents = (env) => (existsSync(join(env.CLAUDEKIT_HOME, 'events.json')) ? JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'events.json'), 'utf8')) : []);
/** The counts besides "command: <name>" (every command, hooks included, counts itself). */
const events = (env) => allEvents(env).filter((e) => e.e !== 'command');
/** A folder under the home folder as `where` shows it, with this platform's separator ("~/code/app", "~\\code\\app"). */
const home = (...parts) => ['~', ...parts].join(sep);
const lineOf = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');
const settings = (env) => JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));

const A = 'aaaa1111-0000-0000-0000-000000000000';
const B = 'bbbb2222-0000-0000-0000-000000000000';
const sA = shortHash(A);
const sB = shortHash(B);

/** A week of readings: chat A and chat B, two quiet stretches, and A and B at once on Wed. */
function weekReadings() {
  const r = (t, s, w, m = 'opus', p = 1) => ({ t, s, p, m, h: 20, hr: t + 3 * HOUR, w, wr: WR, c: 10 });
  return [
    r(at(1, 10), sA, 10),
    r(at(1, 10, 10), sA, 13), // 10 minutes into the work: chat A
    r(at(1, 10, 20), sB, 14, 'sonnet'), // chat B
    r(at(2, 9), sA, 20), // first move after a night: outside Claude Code (an estimate)
    r(at(2, 9, 30), sA, 22),
    r(at(2, 9, 31), sB, 22.5, 'sonnet'), // A → B → A within minutes: at the same time
    r(at(2, 9, 33), sA, 23),
    r(at(3, 10), sA, 30), // outside again
    r(at(3, 10, 20), sA, 33),
    r(at(3, 10, 40), sA, 35),
  ];
}

function saveReadings(env, readings, extra = {}) {
  saveState({ ...emptyState(), readings, ...extra }, env);
}

test('weekMoves: moves by day and by chat; the first move after a quiet stretch is outside Claude Code; chats at once', () => {
  const moves = weekMoves(weekReadings(), weekReadings().at(-1), NOW, f.dayKey);
  assert.deepEqual(moves.byDay.map(({ day, used }) => ({ day, used })), [{ day: '2026-12-01', used: 4 }, { day: '2026-12-02', used: 9 }, { day: '2026-12-03', used: 12 }]);
  assert.deepEqual(moves.chats, [{ s: sA, used: 10.5 }, { s: sB, used: 1.5 }]);
  assert.deepEqual(moves.models, [{ m: 'opus', used: 10.5 }, { m: 'sonnet', used: 1.5 }]);
  assert.equal(moves.outside, 13);
  assert.deepEqual(moves.together.map(({ day, chats }) => ({ day, chats })), [{ day: '2026-12-02', chats: 2 }]);
  // A move well into the work after a quiet stretch (no answer moved the % at first) is the chat's.
  const late = [
    { t: at(3, 8), s: sA, w: 10, wr: WR, m: 'opus' },
    { t: at(3, 10), s: sA, w: 10, wr: WR, m: 'opus' },
    { t: at(3, 10, 20), s: sA, w: 12, wr: WR, m: 'opus' },
  ];
  assert.equal(weekMoves(late, late.at(-1), NOW, f.dayKey).outside, 0);
  // Another week's readings never count.
  const other = [{ t: at(1, 9), s: sA, w: 90, wr: WR - 7 * DAY, m: 'opus' }, ...weekReadings()];
  assert.deepEqual(weekMoves(other, other.at(-1), NOW, f.dayKey).byDay[0], { day: '2026-12-01', used: 4, t: at(1, 10) });
});

test('whereLines: the free view (by day, today, top 3 chats, small print)', () => {
  const readings = weekReadings();
  const cur = readings.at(-1);
  const info = new Map([[sA, { title: 'Fix the auth flow', cwd: '/home/u/code/app', branch: 'fix-auth' }], [sB, { title: null, cwd: '/tmp/scratch', branch: null }]]);
  const lines = whereLines({ cur, moves: weekMoves(readings, cur, NOW, f.dayKey), info, tokens: { interactive: 1_200_000, claudeP: 0 }, peaks: [], pro: false, homeDir: '/home/u', now: NOW, f });
  assert.deepEqual(lines, [
    'Where your week went · week to Sat Dec 5, 9:00 AM · 35% used so far',
    'By day:  Tue 4% · Wed 9% · Thu 12% (today)',
    'Today:   about 12% of your week · your budget is about 34% a day to the reset',
    'Top chats in Claude Code this week:',
    '  1. Fix the auth flow · ~/code/app · about 11%',
    '  2. A chat without a title · /tmp/scratch · about 2%',
    'Two chats ran at the same time on Wed; their split is an estimate.',
    "ClaudeKit's estimate from Claude Code's own usage numbers (whole percents). Use outside Claude Code counts toward the same week.",
  ]);
});

test('whereLines: Pro adds every chat, folders, branches, models, outside Claude Code and 4 weeks; claude -p only in tokens', () => {
  const readings = weekReadings();
  const cur = readings.at(-1);
  const info = new Map([[sA, { title: 'Fix the auth flow', cwd: '/home/u/code/app', branch: 'fix-auth' }], [sB, { title: 'Write the release notes', cwd: '/home/u/code/site', branch: 'main' }]]);
  const peaks = [{ r: WR, w: 35 }, { r: WR - 7 * DAY, w: 88 }, { r: WR - 14 * DAY, w: 97 }];
  const lines = whereLines({ cur, moves: weekMoves(readings, cur, NOW, f.dayKey), info, tokens: { interactive: 1_234_567, claudeP: 400_000 }, peaks, pro: true, homeDir: '/home/u', now: NOW, f });
  assert.ok(lines.includes('Every chat this week:'));
  assert.ok(lines.includes('By folder:  ~/code/app 11% · ~/code/site 2%'));
  assert.ok(lines.includes('By branch:  fix-auth 11% (in ~/code/app) · main 2% (in ~/code/site)'));
  assert.ok(lines.includes('By model:   Opus about 11% · Sonnet about 2%'));
  assert.ok(lines.includes('Outside Claude Code (claude.ai, the apps, other computers): about 13%. This is an estimate.'));
  assert.ok(lines.includes('Last 4 weeks: to Dec 5 35% so far · to Nov 28 88% · to Nov 21 97%'));
  assert.ok(lines.includes("Tokens this week, from the chat files on this computer: interactive 1.2M · claude -p 400K. ClaudeKit can't see claude -p in your limit %, only its tokens."));
  assert.ok(!lines.some((l) => /claude -p \d+%/.test(l)), 'never a % for claude -p');
  assert.ok(!lines.some((l) => l.includes('$')), 'no money');
});

test('chatSummary: title, folder, branch, and tokens by kind, each answer once; entrypoints', () => {
  const { env } = tempHome();
  const dir = join(env.CLAUDE_CONFIG_DIR, 'projects', '-w-app');
  mkdirSync(dir, { recursive: true });
  const usage = { input_tokens: 10, output_tokens: 90, cache_creation_input_tokens: 400, cache_read_input_tokens: 500 };
  const line = (o) => JSON.stringify(o);
  const lines = [
    line({ type: 'user', cwd: '/w/app', gitBranch: 'main', entrypoint: 'cli', timestamp: new Date(at(3, 9)).toISOString(), message: { role: 'user', content: 'Make the login page accept passkeys and also update the docs' } }),
    // One answer written twice (one entry per part): counted once.
    line({ type: 'assistant', cwd: '/w/app', gitBranch: 'feat', entrypoint: 'cli', requestId: 'r1', timestamp: new Date(at(3, 9, 1)).toISOString(), message: { id: 'm1', usage, content: [{ type: 'thinking' }] } }),
    line({ type: 'assistant', cwd: '/w/app', gitBranch: 'feat', entrypoint: 'cli', requestId: 'r1', timestamp: new Date(at(3, 9, 1)).toISOString(), message: { id: 'm1', usage, content: [{ type: 'text', text: 'ok' }] } }),
    line({ type: 'assistant', entrypoint: 'sdk-cli', requestId: 'r2', timestamp: new Date(at(3, 9, 2)).toISOString(), message: { id: 'm2', usage, content: [] } }),
    // Before the week began: not counted.
    line({ type: 'assistant', entrypoint: 'cli', requestId: 'r0', timestamp: new Date(at(1, 9) - 7 * DAY).toISOString(), message: { id: 'm0', usage, content: [] } }),
    // The Agent SDK: neither kind.
    line({ type: 'assistant', entrypoint: 'sdk-ts', requestId: 'r3', timestamp: new Date(at(3, 9, 3)).toISOString(), message: { id: 'm3', usage, content: [] } }),
  ];
  const path = join(dir, 's.jsonl');
  writeFileSync(path, `${lines.join('\n')}\n`);
  const sum = chatSummary({ path }, at(1, 0));
  assert.equal(sum.title, 'Make the login page accept passkeys and…');
  assert.equal(sum.cwd, '/w/app');
  assert.equal(sum.branch, 'feat');
  assert.deepEqual(sum.tokens, { interactive: 1000, claudeP: 1000 });
  writeFileSync(path, `${[...lines, line({ type: 'custom-title', customTitle: 'Passkeys' })].join('\n')}\n`);
  assert.equal(chatSummary({ path }, at(1, 0)).title, 'Passkeys');
  assert.equal(entrypointKind('sdk-cli'), 'claudeP');
  assert.equal(entrypointKind('cli'), 'interactive');
  assert.equal(entrypointKind('claude-vscode'), 'interactive');
  assert.equal(entrypointKind('sdk-py'), null);
  assert.equal(entrypointKind(undefined), null);
  assert.equal(formatTokens(980), '980');
  assert.equal(formatTokens(12_500_000), '13M');
});

test('usage.json keeps the weekly % at each reset (6 weeks), from 0.5.0 on and from the readings already kept', () => {
  let state = emptyState();
  for (let i = 0; i < 8; i += 1) {
    const wr = WR - (7 - i) * 7 * DAY;
    state = addReading({ ...state, readings: [] }, { t: wr - DAY, s: 1, p: 1, m: 'opus', h: 10, hr: wr - DAY + HOUR, w: 50 + i, wr, c: 1 });
  }
  assert.equal(state.weeks.length, 6);
  assert.deepEqual(state.weeks.at(-1), { r: WR, w: 57 });
  // An older file with readings but no "weeks" yet.
  const peaks = weekPeaks({ readings: weekReadings() });
  assert.deepEqual(peaks, [{ r: WR, w: 35 }]);
});

test('where: the free view from real files, the Pro line once a day (not on the setup day), and nothing to show', async () => {
  const { env, root } = tempHome();
  freeHome(env);
  saveReadings(env, weekReadings());
  writeChat(env, { id: A, folder: '-code-app', cwd: join(root, 'code', 'app'), title: 'Fix the auth flow' });
  writeChat(env, { id: B, folder: '-scratch', cwd: join(root, 'scratch'), turns: [['Write the release notes for the new version please and thanks', 'Done']] });
  const w = fakeIo(env);
  assert.equal(await run(['where'], w.io), 0);
  const text = w.text();
  assert.match(text, /^Where your week went · week to Sat Dec 5, 9:00 AM · 35% used so far$/m);
  assert.match(text, lineOf(`  1. Fix the auth flow · ${home('code', 'app')} · about 11%`));
  assert.match(text, lineOf(`  2. Write the release notes for the new ver… · ${home('scratch')} · about 2%`));
  assert.match(text, /Pro shows every chat, each folder and branch, each model, use outside Claude Code, and your last 4 weeks: claudekit-terminal pro$/);
  assert.ok(events(env).some((e) => e.e === 'notice' && e.d === 'where_pro'));
  assert.ok(allEvents(env).some((e) => e.e === 'command' && e.d === 'where'));
  // Once a day.
  const again = fakeIo(env);
  await run(['where'], again.io);
  assert.doesNotMatch(again.text(), /Pro shows/);

  // Not on the setup day.
  const fresh = tempHome();
  freeHome(fresh.env, { created: new Date(NOW - HOUR).toISOString() });
  saveReadings(fresh.env, weekReadings());
  const s = fakeIo(fresh.env);
  await run(['where'], s.io);
  assert.doesNotMatch(s.text(), /Pro shows/);

  // No weekly readings (Team, Enterprise, an API key, or not yet).
  const none = tempHome();
  freeHome(none.env);
  const n = fakeIo(none.env);
  assert.equal(await run(['where'], n.io), 0);
  assert.equal(n.text(), 'No weekly usage from Claude Code yet. It passes your limits to ClaudeKit on Claude Pro, Max and Ultra, after the first reply in a session.');
});

test('where for Pro: every chat and the Pro lines, no Pro hint', async () => {
  const { env, root } = tempHome();
  grandfatherPro(env);
  saveReadings(env, weekReadings(), { weeks: [{ r: WR - 7 * DAY, w: 88 }] });
  writeChat(env, { id: A, folder: '-code-app', cwd: join(root, 'code', 'app'), title: 'Fix the auth flow' });
  const p = fakeIo(env);
  await run(['where'], p.io);
  assert.match(p.text(), /^Every chat this week:$/m);
  assert.match(p.text(), lineOf(`By folder:  ${home('code', 'app')} 11%`));
  assert.match(p.text(), /^Outside Claude Code \(claude\.ai, the apps, other computers\): about 13%\. This is an estimate\.$/m);
  assert.match(p.text(), /^Last 4 weeks: to Dec 5 35% so far · to Nov 28 88%$/m);
  assert.doesNotMatch(p.text(), /Pro shows/);
});

// ---------------------------------------------------------------- B2: since yesterday

test('the since-yesterday line: budget under 70% (free), the run-out time from 70% or with Pro, lasts to the reset', () => {
  const cur = { t: NOW - HOUR, w: 41, wr: WR };
  assert.equal(sinceYesterdayLine({ cur, yesterday: 9, forecast: null, now: NOW, f }), 'ClaudeKit · yesterday: about 9% of your week · 41% used so far · budget about 31% a day to the Sat 9:00 AM reset');
  assert.equal(sinceYesterdayLine({ cur: { ...cur, w: 72 }, yesterday: 9, forecast: { runsOutAt: at(4, 16) }, now: NOW, f }), 'ClaudeKit · yesterday: about 9% of your week · 72% used so far · at this pace it runs out ~Fri 4 PM');
  assert.equal(sinceYesterdayLine({ cur: { ...cur, w: 72 }, yesterday: 9, forecast: { atReset: 96 }, now: NOW, f }), 'ClaudeKit · yesterday: about 9% of your week · 72% used so far · at this pace it lasts to the Sat 9:00 AM reset');
  // Yesterday unknown: it starts at the % used.
  assert.equal(sinceYesterdayLine({ cur, yesterday: null, forecast: null, now: NOW, f }), 'ClaudeKit · 41% used so far · budget about 31% a day to the Sat 9:00 AM reset');
  assert.equal(aboutShare(0.4), 'under 1%');
});

test('yesterdayMove: the last reading yesterday minus the first, with 2+ readings an hour apart and no reset between', () => {
  const r = (t, w, wr = WR) => ({ t, w, wr });
  assert.equal(yesterdayMove([r(at(2, 9), 32), r(at(2, 15), 41), r(at(3, 10), 50)], NOW, f.dayKey), 9);
  assert.equal(yesterdayMove([r(at(2, 9), 32), r(at(2, 9, 30), 41)], NOW, f.dayKey), null);
  assert.equal(yesterdayMove([r(at(2, 9), 32)], NOW, f.dayKey), null);
  assert.equal(yesterdayMove([r(at(2, 1), 95, WR - 7 * DAY), r(at(2, 15), 4)], NOW, f.dayKey), null);
});

function sinceHome({ terminal = {}, w = [32, 41], pro = false } = {}) {
  const home = tempHome();
  if (pro) grandfatherPro(home.env, terminal);
  else freeHome(home.env, terminal);
  markSetUp(home.env);
  saveReadings(home.env, [
    { t: at(2, 9), s: sA, p: 1, m: 'opus', h: 10, hr: at(2, 12), w: w[0], wr: WR },
    { t: at(2, 15), s: sA, p: 2, m: 'opus', h: 30, hr: at(2, 18), w: w[1], wr: WR },
  ]);
  return home;
}
const sinceInput = (source = 'startup') => JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: 'x' });
const shown = (f) => (f.out.length ? JSON.parse(f.out[0]).systemMessage : null);

test('the SessionStart hook shows the line to you once a day (systemMessage, never context for Claude), and counts it', async () => {
  const { env } = sinceHome();
  const s = fakeIo(env, { stdin: sinceInput() });
  assert.equal(await run(['__since', '--hook'], s.io), 0);
  assert.equal(s.out.length, 1);
  const json = JSON.parse(s.out[0]);
  assert.deepEqual(Object.keys(json), ['systemMessage']);
  // The first line a terminal ever shows names the off switch, once.
  assert.equal(json.systemMessage, 'ClaudeKit · yesterday: about 9% of your week · 41% used so far · budget about 31% a day to the Sat 9:00 AM reset (off: claudekit-terminal alerts quiet)');
  assert.equal(terminalOf(env).noticeShown.since, true);
  assert.deepEqual(events(env).map((e) => `${e.e}:${e.d}`), ['notice:since_yesterday']);
  assert.equal(terminalOf(env).sinceDay, TODAY);
  // The next session today: nothing.
  const again = fakeIo(env, { stdin: sinceInput() });
  await run(['__since', '--hook'], again.io);
  assert.equal(shown(again), null);
  // Tomorrow: the line, without the off switch.
  const tomorrow = fakeIo(env, { stdin: sinceInput(), now: NOW + DAY });
  await run(['__since', '--hook'], tomorrow.io);
  assert.equal(shown(tomorrow), 'ClaudeKit · 41% used so far · it resets Sat 9:00 AM');
});

test('the daily line waits: not on the setup day or the day its hook came; not with alerts quiet or off; not for claude -p, a cleared chat, Team or no ClaudeKit', async () => {
  const cases = [
    ['setup day', { terminal: { created: new Date(NOW - HOUR).toISOString() } }],
    ['setupDay set', { terminal: { setupDay: TODAY } }],
    ['hook came today', { terminal: { dailyFrom: TODAY } }],
    ['quiet', { terminal: { alerts: 'quiet' } }],
    ['off', { terminal: { alerts: 'off' } }],
  ];
  for (const [name, opts] of cases) {
    const { env } = sinceHome(opts);
    const s = fakeIo(env, { stdin: sinceInput() });
    assert.equal(await run(['__since', '--hook'], s.io), 0, name);
    assert.equal(shown(s), null, name);
  }
  const { env } = sinceHome();
  const cleared = fakeIo(env, { stdin: sinceInput('clear') });
  await run(['__since', '--hook'], cleared.io);
  assert.equal(shown(cleared), null);
  const script = fakeIo({ ...env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, { stdin: sinceInput() });
  await run(['__since', '--hook'], script.io);
  assert.equal(shown(script), null);
  // Team (no weekly readings).
  const team = tempHome();
  freeHome(team.env);
  markSetUp(team.env);
  const t = fakeIo(team.env, { stdin: sinceInput() });
  await run(['__since', '--hook'], t.io);
  assert.equal(shown(t), null);
  // Removed: nothing, nothing written.
  const gone = tempHome();
  const g = fakeIo(gone.env, { stdin: sinceInput() });
  assert.equal(await run(['__since', '--hook'], g.io), 0);
  assert.equal(existsSync(gone.env.CLAUDEKIT_HOME), false);
  // Broken input never throws.
  assert.equal(await run(['__since', '--hook'], fakeIo(env, { stdin: 'not json' }).io), 0);
});

test('chats about to be deleted: a second line; free gets the Pro clause once a week, Pro the backup command; the status line note stays away', async () => {
  const expiring = { at: new Date(NOW - 10 * MIN).toISOString(), count: 2 };
  const free = sinceHome({ terminal: { expiring } });
  const s = fakeIo(free.env, { stdin: sinceInput() });
  await run(['__since', '--hook'], s.io);
  assert.equal(shown(s).split('\n')[1], "Claude Code deletes 2 of your chats within 3 days, and they aren't backed up. ClaudeKit Pro backs them up: claudekit-terminal pro");
  assert.deepEqual(events(free.env).map((e) => e.d), ['since_yesterday', 'since_yesterday_backup_pro']);
  assert.equal(terminalOf(free.env).salesNote.by, 'backup');
  assert.equal(terminalOf(free.env).expiryNote.day, '2026-12-03');

  // The week's Pro mention already used: the first sentence only.
  const used = sinceHome({ terminal: { expiring, salesNote: { at: new Date(NOW - 2 * DAY).toISOString(), by: 'free_once' } } });
  const u = fakeIo(used.env, { stdin: sinceInput() });
  await run(['__since', '--hook'], u.io);
  assert.equal(shown(u).split('\n')[1], "Claude Code deletes 2 of your chats within 3 days, and they aren't backed up.");

  // A count over an hour old is counted again (Claude Code may have swept those chats at this session's start).
  const stale = sinceHome({ terminal: { expiring: { at: new Date(NOW - 2 * HOUR).toISOString(), count: 2 } } });
  const st = fakeIo(stale.env, { stdin: sinceInput() });
  await run(['__since', '--hook'], st.io);
  assert.equal(shown(st).split('\n').length, 1);
  assert.equal(terminalOf(stale.env).expiring.count, 0);

  const pro = sinceHome({ terminal: { expiring }, pro: true, w: [63, 72] });
  const p = fakeIo(pro.env, { stdin: sinceInput() });
  await run(['__since', '--hook'], p.io);
  const [first, second] = shown(p).split('\n');
  assert.match(first, /^ClaudeKit · yesterday: about 9% of your week · 72% used so far · at this pace it (runs out ~\w{3} \d+ [AP]M|lasts to the Sat 9:00 AM reset) \(off: claudekit-terminal alerts quiet\)$/);
  assert.equal(second, "Claude Code deletes 2 of your chats within 3 days, and they aren't backed up. Back them up: claudekit-terminal backup");
});

test('setup adds the SessionStart hook (5 s, not in the background); not with --no-alert or from the plugin; remove takes it out', async () => {
  const { env } = tempHome();
  const s = fakeIo(env);
  assert.equal(await run(['setup'], s.io), 0);
  const hook = settings(env).hooks.SessionStart[0].hooks[0];
  assert.deepEqual(hook, { type: 'command', command: 'claudekit-terminal __since --hook', timeout: 5 });
  assert.equal(terminalOf(env).dailyFrom, TODAY);
  assert.equal(terminalOf(env).setupDay, TODAY);
  assert.equal(await run(['remove'], fakeIo(env).io), 0);
  assert.equal(settings(env).hooks?.SessionStart, undefined);

  const quiet = tempHome();
  await run(['setup', '--no-alert'], fakeIo(quiet.env).io);
  assert.equal(settings(quiet.env).hooks?.SessionStart, undefined);

  const plugin = tempHome();
  await run(['setup', '--ref', 'plugin'], fakeIo(plugin.env).io);
  assert.equal(settings(plugin.env).hooks?.SessionStart, undefined);
  assert.ok(settings(plugin.env).hooks.Stop);

  // alerts on adds it later (shown from the next day).
  const later = fakeIo(quiet.env);
  await run(['alerts', 'on'], later.io);
  assert.equal(settings(quiet.env).hooks.SessionStart[0].hooks[0].command, 'claudekit-terminal __since --hook');
});

// ---------------------------------------------------------------- B3: "Claude is back" free once

function limitHome({ terminal = {}, pro = false, h = 100 } = {}) {
  const home = tempHome();
  if (pro) grandfatherPro(home.env, terminal);
  else freeHome(home.env, terminal);
  markSetUp(home.env);
  saveReadings(home.env, [{ t: NOW - MIN, s: sA, p: 1, m: 'opus', h, hr: NOW + 2 * HOUR, w: 40, wr: WR }]);
  return home;
}
const stopFailure = () => JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit' });
const lineInput = (h = 100) => JSON.stringify({ model: { display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: h, resets_at: (NOW + 2 * HOUR) / 1000 }, seven_day: { used_percentage: 40, resets_at: WR / 1000 } } });
const lineIo = (env, columns = null) => {
  const io = fakeIo(columns ? { ...env, COLUMNS: String(columns) } : env).io;
  io.quietNotify = io.notify;
  return io;
};

test('a free user\'s first limit (after the setup day) arms "Claude is back" once, and the line says "alert on (free once)"', async () => {
  const { env } = limitHome();
  let started = 0;
  const h = fakeIo(env, { stdin: stopFailure() });
  h.io.startWaiter = () => (started += 1);
  assert.equal(await run(['notify', '--hook'], h.io), 0);
  assert.equal(started, 1);
  assert.deepEqual(readAlert(env), { at: NOW + 2 * HOUR + 30_000, names: ['5-hour session'], armedAt: NOW, pid: null, free: true });
  assert.ok(terminalOf(env).freeBack);
  assert.deepEqual(events(env).map((e) => `${e.e}:${e.d}`), ['alert:armed_free_once']);
  assert.match(statusLineFor(lineInput(), ['--no-color'], lineIo(env)), /5h 100% · back 1:00 PM · alert on \(free once\)/);
  // The same limit again before the reset: nothing more.
  const again = fakeIo(env, { stdin: stopFailure() });
  await run(['notify', '--hook'], again.io);
  assert.deepEqual(events(env).filter((e) => e.e === 'alert' || e.e === 'pro_gate').map((e) => e.d), ['armed_free_once']);
});

test('the free one is never used up on the setup day, with alerts off, or with no reset time', async () => {
  for (const [name, opts] of [
    ['setup day', { terminal: { created: new Date(NOW - HOUR).toISOString() } }],
    ['alerts off', { terminal: { alerts: 'off' } }],
  ]) {
    const { env } = limitHome(opts);
    const h = fakeIo(env, { stdin: stopFailure() });
    h.io.startWaiter = () => assert.fail(`${name}: must not arm`);
    await run(['notify', '--hook'], h.io);
    assert.equal(readAlert(env), null, name);
    assert.equal(terminalOf(env).freeBack, undefined, name);
    assert.deepEqual(events(env).map((e) => e.d), ['notify_auto'], name);
  }
  // Team: no readings, so no reset time.
  const team = tempHome();
  freeHome(team.env);
  markSetUp(team.env);
  const t = fakeIo(team.env, { stdin: stopFailure() });
  t.io.startWaiter = () => assert.fail('no reset time: must not arm');
  await run(['notify', '--hook'], t.io);
  assert.equal(terminalOf(team.env).freeBack, undefined);
});

test('the free one at the reset: the Pro clause while the week\'s mention is open, plain after it or with alerts quiet, nothing with alerts off', async () => {
  // The waiter (__wait) says it when the alert is due.
  const { env } = limitHome({ terminal: { freeBack: { at: new Date(NOW).toISOString() } } });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW - MIN, names: ['5-hour session'], free: true }));
  const w = fakeIo(env);
  assert.equal(await run(['__wait'], w.io), 0);
  assert.deepEqual(w.notified, [{ title: 'Claude is back', message: "Your Claude limit has reset. Pick up where you left off. This one's free; ClaudeKit Pro sends it every time." }]);
  assert.equal(terminalOf(env).salesNote.by, 'free_once');
  assert.ok(events(env).some((e) => e.e === 'alert' && e.d === 'fired_free_once'));

  for (const [name, terminal, expected] of [
    ['mention used', { salesNote: { at: new Date(NOW - DAY).toISOString(), by: 'backup' } }, 'Your Claude limit has reset. Pick up where you left off.'],
    ['quiet', { alerts: 'quiet' }, 'Your Claude limit has reset. Pick up where you left off.'],
  ]) {
    const home = limitHome({ terminal: { freeBack: { at: new Date(NOW).toISOString() }, ...terminal } });
    writeFileSync(join(home.env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW - MIN, names: ['5-hour session'], free: true }));
    const q = fakeIo(home.env);
    await run(['__wait'], q.io);
    assert.deepEqual(q.notified.map((n) => n.message), [expected], name);
  }
  // Turned off after it was armed: nothing, and the free one is free again.
  const off = limitHome({ terminal: { freeBack: { at: new Date(NOW).toISOString() }, alerts: 'off' } });
  writeFileSync(join(off.env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW - MIN, names: ['5-hour session'], free: true }));
  const o = fakeIo(off.env);
  await run(['__wait'], o.io);
  assert.deepEqual(o.notified, []);
  assert.equal(terminalOf(off.env).freeBack, undefined);
  // The status line's safety net says the same.
  const missed = limitHome({ terminal: { freeBack: { at: new Date(NOW).toISOString() } } });
  writeFileSync(join(missed.env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW - MIN, names: [], free: true, pid: 999_999 }));
  const notified = [];
  const io = lineIo(missed.env);
  io.quietNotify = (title, message) => notified.push(message);
  statusLineFor(lineInput(50), ['--no-color'], io);
  assert.equal(notified.length, 1);
  assert.match(notified[0], /This one's free; ClaudeKit Pro sends it every time\.$/);
});

test('after the free one: the gate on the line once a week (dropped first when narrow), or in usage or where that day; never both', async () => {
  const used = { freeBack: { at: new Date(NOW - 3 * DAY).toISOString() } };
  const { env } = limitHome({ terminal: used });
  const line = statusLineFor(lineInput(), ['--no-color'], lineIo(env));
  assert.match(line, /5h 100% · back 1:00 PM · alert: claudekit-terminal pro/);
  assert.equal(terminalOf(env).salesNote.by, 'gate_line');
  // The same limit, redrawn: still there (the same mention).
  assert.match(statusLineFor(lineInput(), ['--no-color'], lineIo(env)), /alert: claudekit-terminal pro/);

  // A narrow window drops it first, so the week's mention stays open for usage.
  const narrow = limitHome({ terminal: used });
  const short = statusLineFor(lineInput(), ['--no-color'], lineIo(narrow.env, 60));
  assert.doesNotMatch(short, /alert:/);
  assert.match(short, /5h 100%/);
  assert.equal(terminalOf(narrow.env).salesNote, undefined);
  const h = fakeIo(narrow.env, { stdin: stopFailure() });
  await run(['notify', '--hook'], h.io);
  assert.ok(events(narrow.env).some((e) => e.e === 'pro_gate' && e.d === 'notify_after_free'));
  const u = fakeIo(narrow.env);
  await run(['usage'], u.io);
  assert.match(u.text(), /A limit stopped Claude today\. ClaudeKit Pro would have told you when Claude was back \(1:00 PM\), even with the terminal closed: claudekit-terminal pro$/);
  assert.equal(terminalOf(narrow.env).salesNote.by, 'gate_usage');
  const u2 = fakeIo(narrow.env);
  await run(['usage'], u2.io);
  assert.doesNotMatch(u2.text(), /A limit stopped Claude today/);

  // Quiet: no gate anywhere. Pro: "alert on" with an armed alert, never the gate.
  const quiet = limitHome({ terminal: { ...used, alerts: 'quiet' } });
  assert.doesNotMatch(statusLineFor(lineInput(), ['--no-color'], lineIo(quiet.env)), /alert:|alert on/);
  const pro = limitHome({ pro: true });
  writeFileSync(join(pro.env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW + 2 * HOUR + 30_000, names: ['5-hour session'], pid: process.pid }));
  assert.match(statusLineFor(lineInput(), ['--no-color'], lineIo(pro.env)), /back 1:00 PM · alert on( |$)/);
});

test('loadState reads the kept weeks', () => {
  const { env } = tempHome();
  saveReadings(env, [], { weeks: [{ r: WR, w: 41 }, { r: 'x', w: 1 }] });
  assert.deepEqual(loadState(env).weeks, [{ r: WR, w: 41 }]);
});

test('alerts quiet and off say only what is true for this person (free unused, free used, Pro); off cancels a waiting one', async () => {
  const reply = async (terminal, mode, pro = false) => {
    const home = limitHome({ terminal, pro });
    const f = fakeIo(home.env);
    await run(['alerts', mode], f.io);
    const s = fakeIo(home.env);
    await run(['alerts'], s.io);
    return { said: f.text(), status: s.text().split('\n')[0], env: home.env };
  };
  const used = { freeBack: { at: new Date(NOW - 3 * DAY).toISOString() } };
  assert.match((await reply({}, 'quiet')).said, /The 70% and 90% limit alerts and your one free "Claude is back" stay on\.$/);
  assert.equal((await reply({}, 'quiet')).status, 'Alerts are quiet: only the 70% and 90% limit alerts, and your one free "Claude is back".');
  assert.match((await reply(used, 'quiet')).said, /until you turn them back on \(claudekit-terminal alerts on\)\. The 70% and 90% limit alerts stay on\.$/);
  assert.equal((await reply(used, 'quiet')).status, 'Alerts are quiet: only the 70% and 90% limit alerts.');
  assert.match((await reply({}, 'quiet', true)).said, /The 70% and 90% limit alerts and "Claude is back" stay on\.$/);
  assert.equal((await reply({}, 'quiet', true)).status, 'Alerts are quiet: only the 70% and 90% limit alerts, and "Claude is back".');
  assert.equal((await reply(used, 'off')).said, 'Alerts are off: no desktop alerts and no daily line from ClaudeKit. The status line stays. On again: claudekit-terminal alerts on');
  assert.equal((await reply({}, 'off', true)).said, 'Alerts are off: no desktop alerts and no daily line from ClaudeKit, including "Claude is back". The status line stays. On again: claudekit-terminal alerts on');

  // Off while the free one waits: it's cancelled and stays unused.
  const waiting = limitHome({ terminal: used });
  writeFileSync(join(waiting.env.CLAUDEKIT_HOME, 'alert.json'), JSON.stringify({ at: NOW + HOUR, names: ['5-hour session'], free: true }));
  const off = fakeIo(waiting.env);
  await run(['alerts', 'off'], off.io);
  assert.equal(readAlert(waiting.env), null);
  assert.equal(terminalOf(waiting.env).freeBack, undefined);
  assert.match(off.text(), /including your free "Claude is back" \(it stays unused/);

  // Pro with alerts off: a limit sets nothing by itself (notify still does when asked).
  const pro = limitHome({ pro: true, terminal: { alerts: 'off' } });
  const h = fakeIo(pro.env, { stdin: stopFailure() });
  h.io.startWaiter = () => assert.fail('alerts off: must not arm');
  await run(['notify', '--hook'], h.io);
  assert.equal(readAlert(pro.env), null);
});

test('setup says the daily line starts tomorrow, only when it added its hook with alerts on; the plugin message names the plans', async () => {
  const { env } = tempHome();
  const s = fakeIo(env);
  await run(['setup'], s.io);
  assert.match(s.text(), /^ {2}✓ From tomorrow, one line at your first Claude Code session of the day: yesterday's share of your week and where it's heading \(on Claude Pro, Max or Ultra; off: claudekit-terminal alerts quiet\)$/m);
  const again = fakeIo(env);
  await run(['setup'], again.io);
  assert.doesNotMatch(again.text(), /From tomorrow/);
  for (const args of [['setup', '--no-alert'], ['setup', '--ref', 'plugin']]) {
    const home = tempHome();
    const f = fakeIo(home.env);
    await run(args, f.io);
    assert.doesNotMatch(f.text(), /From tomorrow/, args.join(' '));
  }
});
