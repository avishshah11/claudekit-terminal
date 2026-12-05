import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { colorEnabled, formatStatusLine, makeFormatters, parseInput } from '../lib/statusline.js';

const BIN = fileURLToPath(new URL('../bin/claudekit-terminal.js', import.meta.url));

// Fixed clock: Monday 2026-11-23 10:00 UTC, formatted in UTC with en-US.
const NOW = Date.UTC(2026, 10, 23, 10, 0);
const HOUR = 3600;
const sec = (ms) => Math.floor(ms / 1000);
const { formatTime, formatWeekday } = makeFormatters({ locale: 'en-US', timeZone: 'UTC' });
const plain = { now: NOW, color: false, formatTime, formatWeekday };
const colored = { ...plain, color: true };

const THU_9AM = sec(Date.UTC(2026, 10, 26, 9, 0)); // 71h after NOW

function input({ model = 'Opus 5.5', five, week } = {}) {
  const data = { model: { id: 'claude-opus-5-5', display_name: model }, version: '2.1.90' };
  if (five || week) {
    data.rate_limits = {};
    if (five) data.rate_limits.five_hour = five;
    if (week) data.rate_limits.seven_day = week;
  }
  return JSON.stringify(data);
}

const G = '\x1b[32m';
const Y = '\x1b[33m';
const R = '\x1b[31m';
const X = '\x1b[0m';

test('normal: model, 5h and week with daily budget', () => {
  const raw = input({
    five: { used_percentage: 42.3, resets_at: sec(NOW) + 5 * HOUR + 600 },
    week: { used_percentage: 61.2, resets_at: THU_9AM },
  });
  assert.equal(
    formatStatusLine(raw, plain),
    'Opus 5.5 │ 5h 42% · resets 3:10 PM │ week 61% · Thu 9:00 AM · ~13%/day',
  );
  assert.equal(
    formatStatusLine(raw, colored),
    `Opus 5.5 │ 5h ${G}42%${X} · resets 3:10 PM │ week ${G}61%${X} · Thu 9:00 AM · ~13%/day`,
  );
});

test('injected formatters are used for times', () => {
  const raw = input({
    five: { used_percentage: 10, resets_at: sec(NOW) + HOUR },
    week: { used_percentage: 10, resets_at: THU_9AM },
  });
  const line = formatStatusLine(raw, {
    now: NOW,
    color: false,
    formatTime: (d) => `T${d.getUTCHours()}`,
    formatWeekday: () => 'Day',
  });
  assert.equal(line, 'Opus 5.5 │ 5h 10% · resets T11 │ week 10% · Day T9 · ~30%/day');
});

test('near limit: yellow at 70-89, red at 90+', () => {
  const raw = input({
    five: { used_percentage: 93, resets_at: sec(NOW) + 2 * HOUR },
    week: { used_percentage: 78, resets_at: THU_9AM },
  });
  assert.equal(
    formatStatusLine(raw, colored),
    `Opus 5.5 │ 5h ${R}93%${X} · resets 12:00 PM │ week ${Y}78%${X} · Thu 9:00 AM · ~7%/day`,
  );
});

test('color thresholds use the shown (rounded) percent', () => {
  const at = (pct) =>
    formatStatusLine(input({ five: { used_percentage: pct, resets_at: sec(NOW) + HOUR } }), colored);
  assert.ok(at(69.4).includes(`${G}69%`));
  assert.ok(at(69.6).includes(`${Y}70%`));
  assert.ok(at(89.4).includes(`${Y}89%`));
  assert.ok(at(89.5).includes(`${R}90%`));
  assert.ok(at(100).includes(`${R}100%`));
});

test('tiny budget shows "under 1%/day"; nothing left shows no budget', () => {
  const sixDays = sec(NOW) + 6 * 24 * HOUR;
  assert.equal(
    formatStatusLine(input({ week: { used_percentage: 98, resets_at: sixDays } }), plain),
    'Opus 5.5 │ week 98% · Sun 10:00 AM · under 1%/day',
  );
  assert.equal(
    formatStatusLine(input({ week: { used_percentage: 100, resets_at: sixDays } }), plain),
    'Opus 5.5 │ week 100% · back Sun 10:00 AM',
  );
});

test('budget still shows at exactly 24h before reset', () => {
  const raw = input({ week: { used_percentage: 60, resets_at: sec(NOW) + 24 * HOUR } });
  assert.equal(formatStatusLine(raw, plain), 'Opus 5.5 │ week 60% · Tue 10:00 AM · ~40%/day');
});

test('last day nudge: 25%+ left within 24h of weekly reset', () => {
  const raw = input({ week: { used_percentage: 50, resets_at: sec(NOW) + 10 * HOUR + 20 * 60 } });
  assert.equal(formatStatusLine(raw, plain), 'Opus 5.5 │ week 50% · Mon 8:20 PM · use it: resets in 10h');

  const almost10h = input({ week: { used_percentage: 50, resets_at: sec(NOW) + 10 * HOUR - 1 } });
  assert.match(formatStatusLine(almost10h, plain), /use it: resets in 10h$/);

  const exactly25 = input({ week: { used_percentage: 75, resets_at: sec(NOW) + 3 * HOUR } });
  assert.equal(formatStatusLine(exactly25, plain), 'Opus 5.5 │ week 75% · Mon 1:00 PM · use it: resets in 3h');

  const minutes = input({ week: { used_percentage: 10, resets_at: sec(NOW) + 45 * 60 } });
  assert.equal(formatStatusLine(minutes, plain), 'Opus 5.5 │ week 10% · Mon 10:45 AM · use it: resets in 45m');
});

test('last day with under 25% left: no budget and no nudge', () => {
  const raw = input({ week: { used_percentage: 80, resets_at: sec(NOW) + 10 * HOUR } });
  assert.equal(formatStatusLine(raw, plain), 'Opus 5.5 │ week 80% · Mon 8:00 PM');
});

test('missing rate limits (API key users, older versions): model only', () => {
  assert.equal(formatStatusLine(input(), plain), 'Opus 5.5');
  assert.equal(formatStatusLine(JSON.stringify({ model: { display_name: 'Sonnet' }, rate_limits: {} }), plain), 'Sonnet');
  assert.equal(formatStatusLine(JSON.stringify({ model: { display_name: 'Sonnet' }, rate_limits: null }), plain), 'Sonnet');
  assert.equal(formatStatusLine(JSON.stringify({ model: { display_name: 'Sonnet' }, rate_limits: 'x' }), plain), 'Sonnet');
});

test('partial windows are shown on their own', () => {
  assert.equal(
    formatStatusLine(input({ five: { used_percentage: 5, resets_at: sec(NOW) + HOUR } }), plain),
    'Opus 5.5 │ 5h 5% · resets 11:00 AM',
  );
  assert.equal(formatStatusLine(input({ week: { used_percentage: 61 } }), plain), 'Opus 5.5 │ week 61%');
  assert.equal(formatStatusLine(input({ five: { used_percentage: 5 } }), plain), 'Opus 5.5 │ 5h 5%');
});

test('bad field values never print undefined or NaN', () => {
  const weird = [
    { five: { used_percentage: null, resets_at: null }, week: { used_percentage: 'abc', resets_at: 'abc' } },
    { five: { resets_at: sec(NOW) + HOUR }, week: { used_percentage: {}, resets_at: [] } },
    { five: { used_percentage: 20, resets_at: 'not a date' }, week: { used_percentage: 30, resets_at: {} } },
    { five: { used_percentage: Infinity }, week: { used_percentage: -5, resets_at: -1 } },
  ];
  for (const w of weird) {
    const line = formatStatusLine(input(w), plain);
    assert.doesNotMatch(line, /undefined|NaN|null|Infinity|\[object/, line);
    assert.ok(line.startsWith('Opus 5.5'), line);
  }
  assert.equal(
    formatStatusLine(input({ five: { used_percentage: 20, resets_at: 'not a date' } }), plain),
    'Opus 5.5 │ 5h 20%',
  );
  assert.equal(formatStatusLine(input({ week: { used_percentage: -5 } }), plain), 'Opus 5.5 │ week 0%');
});

test('a window whose reset time has passed is dropped', () => {
  const raw = input({
    five: { used_percentage: 99, resets_at: sec(NOW) - 60 },
    week: { used_percentage: 40, resets_at: THU_9AM },
  });
  assert.equal(formatStatusLine(raw, plain), 'Opus 5.5 │ week 40% · Thu 9:00 AM · ~20%/day');
});

test('resets_at in milliseconds or ISO form is tolerated', () => {
  const ms = input({ five: { used_percentage: 1, resets_at: NOW + 3600_000 } });
  const iso = input({ five: { used_percentage: 1, resets_at: '2026-11-23T11:00:00Z' } });
  assert.equal(formatStatusLine(ms, plain), 'Opus 5.5 │ 5h 1% · resets 11:00 AM');
  assert.equal(formatStatusLine(iso, plain), 'Opus 5.5 │ 5h 1% · resets 11:00 AM');
});

test('garbage stdin prints "Claude"', () => {
  for (const raw of ['', '   ', 'not json', '{', 'null', '42', '[]', '"str"', 'true', undefined, null]) {
    assert.equal(formatStatusLine(raw, plain), 'Claude', String(raw));
  }
  assert.equal(parseInput('{"a":1}').a, 1);
});

test('model name falls back to id, then "Claude", and is kept on one line', () => {
  assert.equal(formatStatusLine(JSON.stringify({ model: { id: 'claude-x' } }), plain), 'claude-x');
  assert.equal(formatStatusLine(JSON.stringify({ model: { display_name: '' } }), plain), 'Claude');
  assert.equal(formatStatusLine(JSON.stringify({ model: 'Opus' }), plain), 'Claude');
  assert.equal(formatStatusLine(JSON.stringify({ model: { display_name: 'Op\nus\x1b[31m' } }), plain), 'Opus[31m');
  assert.equal(
    formatStatusLine(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 3 } } }), plain),
    'Claude │ 5h 3%',
  );
});

test('NO_COLOR and --no-color turn colors off', () => {
  assert.equal(colorEnabled([], {}), true);
  assert.equal(colorEnabled([], { NO_COLOR: '1' }), false);
  assert.equal(colorEnabled([], { NO_COLOR: '' }), true); // per no-color.org: empty means unset
  assert.equal(colorEnabled(['--no-color'], {}), false);
});

test('default formatters give short times with plain spaces', () => {
  const f = makeFormatters({ locale: 'en-US', timeZone: 'America/New_York' });
  const d = new Date(Date.UTC(2026, 10, 26, 14, 0)); // 9:00 AM in New York
  assert.equal(f.formatTime(d), '9:00 AM');
  assert.equal(f.formatWeekday(d), 'Thu');
});

// End-to-end through the real bin (uses the real clock, so only checks shape).
// Never touch the real ~/.claude or ~/.claudekit from tests.
const TMP = mkdtempSync(join(tmpdir(), 'ck-statusline-'));
const SAFE_ENV = { CLAUDEKIT_HOME: join(TMP, 'kit'), CLAUDE_CONFIG_DIR: join(TMP, 'claude'), CLAUDEKIT_API: 'http://127.0.0.1:9', DO_NOT_TRACK: '1' };

function runBin(stdin, { args = [], env = {} } = {}) {
  const baseEnv = { ...process.env, ...SAFE_ENV };
  delete baseEnv.NO_COLOR;
  return spawnSync(process.execPath, [BIN, ...args], {
    input: stdin,
    env: { ...baseEnv, ...env },
    encoding: 'utf8',
    timeout: 5000,
  });
}

const liveInput = () =>
  input({
    five: { used_percentage: 42, resets_at: sec(Date.now()) + 3 * HOUR },
    week: { used_percentage: 61, resets_at: sec(Date.now()) + 3 * 24 * HOUR },
  });

test('bin: prints one colored line and exits 0', () => {
  const r = runBin(liveInput());
  assert.equal(r.status, 0);
  assert.equal(r.stdout.split('\n').length, 2); // one line + trailing newline
  assert.match(r.stdout, /^Opus 5\.5 │ 5h \x1b\[32m42%\x1b\[0m · resets .+ │ week \x1b\[32m61%\x1b\[0m · .+ · ~\d+%\/day\n$/);
});

test('bin: NO_COLOR env and --no-color flag print no escape codes', () => {
  for (const r of [runBin(liveInput(), { env: { NO_COLOR: '1' } }), runBin(liveInput(), { args: ['--no-color'] })]) {
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout, /\x1b/);
    assert.match(r.stdout, /^Opus 5\.5 │ 5h 42% · resets /);
  }
});

test('bin: garbage or empty stdin prints "Claude" and exits 0', () => {
  for (const stdin of ['garbage{{', '', '\x00\x01\x02']) {
    const r = runBin(stdin);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'Claude\n');
    assert.equal(r.stderr, '');
  }
});

test('bin: works with the sample JSON from the Claude Code docs', () => {
  // Shape copied from https://code.claude.com/docs/en/statusline (resets moved into the future).
  const doc = {
    cwd: '/current/working/directory',
    session_id: 'abc123...',
    model: { id: 'claude-opus-5-5', display_name: 'Opus' },
    workspace: { current_dir: '/current/working/directory', project_dir: '/original/project/directory' },
    version: '2.1.90',
    context_window: { used_percentage: 8, remaining_percentage: 92 },
    rate_limits: {
      five_hour: { used_percentage: 23.5, resets_at: sec(Date.now()) + 2 * HOUR },
      seven_day: { used_percentage: 41.2, resets_at: sec(Date.now()) + 4 * 24 * HOUR },
      spend_limit: { used_percentage: 62.8, resets_at: sec(Date.now()) + 20 * 24 * HOUR },
    },
  };
  const out = execFileSync(process.execPath, [BIN, '--no-color'], { input: JSON.stringify(doc), encoding: 'utf8', env: { ...process.env, ...SAFE_ENV } });
  assert.match(out, /^Opus · ctx 8% │ 5h 24% · resets .+ │ week 41% · .+ · ~1[45]%\/day │ spend 63%\n$/);
});
