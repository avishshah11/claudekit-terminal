// 0.4 #5 and #6: the status line fits its pane (compact, the default), three layouts (compact, full,
// limits), and the weekly run-out time or % at reset (free from 70%, Pro from 20%).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { paneWidth, run, statusLineFor } from '../lib/cli.js';
import { weeklyForecast, WEEK_MS } from '../lib/insights.js';
import { DEFAULT_PRESET, fitParts, formatStatusLine, readPreset, visibleWidth } from '../lib/statusline.js';
import { T0, fakeIo, freeHome, grandfatherPro, tempHome } from './helpers.js';

const NOW = T0 + 3_600_000;
const DAY = 86_400_000;
const f = { formatTime: (d) => `T${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`, formatWeekday: () => 'Thu', formatHour: (d) => `H${d.getUTCHours()}` };

function input({ five = 62, week = 41, weekResetIn = 2 * DAY, ctx = 45 } = {}) {
  return {
    model: { display_name: 'Opus 5.5' },
    context_window: { used_percentage: ctx },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.round((NOW + 2 * 3_600_000) / 1000) },
      seven_day: { used_percentage: week, resets_at: Math.round((NOW + weekResetIn) / 1000) },
    },
  };
}

const insights = { promptCost: 3, forecast: { runsOutAt: NOW + 3_600_000 }, repliesLeft: 6, weekForecast: { atReset: 78 } };
const line = (opts = {}, data = input()) => formatStatusLine(data, { now: NOW, color: false, ...f, insights, ...opts });

test('presets: compact is the default, minimal means compact, anything else falls back', () => {
  assert.equal(DEFAULT_PRESET, 'compact');
  assert.equal(readPreset('minimal'), 'compact');
  assert.equal(readPreset('limits'), 'limits');
  assert.equal(readPreset('full'), 'full');
  assert.equal(readPreset('rainbow'), 'compact');
  assert.equal(readPreset(undefined), 'compact');
});

test('full shows every part, as in 0.3; compact with no width known is the same line', () => {
  const full = line({ preset: 'full' });
  assert.equal(full, 'Opus 5.5 · ctx 45% │ 5h 62% +3% · resets T13:00 · out ~T12:00 · ~6 replies left │ week 41% · Thu T11:00 · ~30%/day · ~78% at reset');
  assert.equal(line({ preset: 'compact' }), full);
  assert.equal(line({ preset: 'compact', width: null }), full);
  // Wide enough: nothing dropped.
  assert.equal(line({ preset: 'compact', width: 200 }), full);
  // full never drops, however narrow.
  assert.equal(line({ preset: 'full', width: 40 }), full);
});

test('compact drops the least important parts first, so the line fits and never wraps', () => {
  const widths = [120, 100, 90, 80, 70, 60, 50, 40, 30];
  let previous = Infinity;
  for (const width of widths) {
    const text = line({ preset: 'compact', width });
    const shown = visibleWidth(text);
    assert.ok(shown <= width || /^5h 62% │ week 41%$/.test(text), `${width}: ${text}`);
    assert.ok(shown <= previous, 'narrower never shows more');
    previous = shown;
    // The limits and their %s always stay.
    assert.match(text, /5h 62%/);
    assert.match(text, /week 41%/);
  }
  // The order things go: daily budget, then the prompt's cost, model, context...
  assert.equal(line({ preset: 'compact', width: 120 }), 'Opus 5.5 · ctx 45% │ 5h 62% +3% · resets T13:00 · out ~T12:00 · ~6 replies left │ week 41% · Thu T11:00 · ~78% at reset');
  assert.equal(line({ preset: 'compact', width: 110 }), 'ctx 45% │ 5h 62% · resets T13:00 · out ~T12:00 · ~6 replies left │ week 41% · Thu T11:00 · ~78% at reset');
  assert.equal(line({ preset: 'compact', width: 80 }), '5h 62% · resets T13:00 · out ~T12:00 │ week 41% · Thu T11:00 · ~78% at reset');
  assert.equal(line({ preset: 'compact', width: 60 }), '5h 62% · resets T13:00 · out ~T12:00 │ week 41% · Thu T11:00');
  assert.equal(line({ preset: 'compact', width: 40 }), '5h 62% · resets T13:00 │ week 41%');
  // Narrower than the two limits: they stay anyway (a status line never hides your limits).
  assert.equal(line({ preset: 'compact', width: 10 }), '5h 62% │ week 41%');
});

test('compact keeps the near-limit hint over the run-out time, and colours never count toward the width', () => {
  const data = input({ five: 93 });
  const coloured = formatStatusLine(data, { now: NOW, ...f, insights, handoffHint: true, width: 60 });
  assert.match(coloured, /near limit: \/ck-handoff/);
  assert.ok(visibleWidth(coloured) <= 60, coloured);
  assert.ok(coloured.length > visibleWidth(coloured));
  assert.equal(visibleWidth('\x1b[31m93%\x1b[0m'), 3);
});

test('limits shows only the 5-hour and weekly limits (no model, context, cost, budget or notices)', () => {
  const text = line({ preset: 'limits', notice: 'Pro features end Jan 31', expiry: 'Claude Code deletes 2 chats ≤3d' });
  assert.equal(text, '5h 62% · resets T13:00 · out ~T12:00 │ week 41% · Thu T11:00 · ~78% at reset');
  // An API plan (no limits): the model name, as always.
  assert.equal(formatStatusLine({ model: { display_name: 'Opus 5.5' } }, { now: NOW, color: false, ...f, preset: 'limits' }), 'Opus 5.5');
  // And it fits a narrow pane too.
  assert.equal(line({ preset: 'limits', width: 35 }), '5h 62% · resets T13:00 │ week 41%');
});

test('the weekly forecast segment: "out ~Thu 4 PM" before the reset, "~78% at reset" when it lasts', () => {
  const out = line({ preset: 'full', insights: { weekForecast: { runsOutAt: NOW + DAY + 4 * 3_600_000 } } });
  assert.match(out, /week 41% · Thu T11:00 · ~30%\/day · out ~Thu H15$/);
  const lasts = line({ preset: 'full', insights: { weekForecast: { atReset: 78.4 } } });
  assert.match(lasts, /· ~78% at reset$/);
  // A run-out after the reset isn't shown as one; nothing at 100% (the line says "back").
  assert.doesNotMatch(line({ preset: 'full', insights: { weekForecast: { runsOutAt: NOW + 5 * DAY } } }), /out ~Thu/);
  assert.match(line({ preset: 'full', insights: { weekForecast: { atReset: 80 } } }, input({ week: 100 })), /week 100% · back Thu T11:00$/);
});

test('weeklyForecast: the average pace since the window began, a day of the window needed', () => {
  const reset = NOW + 3 * DAY; // 4 days in
  assert.deepEqual(weeklyForecast({ w: 40, wr: reset }, NOW), { atReset: 70 });
  const fast = weeklyForecast({ w: 80, wr: reset }, NOW);
  assert.ok(Math.abs(fast.runsOutAt - (NOW + DAY)) < 1000, 'runs out a day from now at 20%/day');
  assert.equal(weeklyForecast({ w: 30, wr: NOW + WEEK_MS - DAY / 2 }, NOW), null, 'half a day in: too early');
  assert.equal(weeklyForecast({ w: 100, wr: reset }, NOW), null);
  assert.equal(weeklyForecast({ w: 0, wr: reset }, NOW), null);
  assert.equal(weeklyForecast({ w: 50, wr: NOW - 1 }, NOW), null);
  assert.equal(weeklyForecast({ w: null, wr: reset }, NOW), null);
});

test('paneWidth reads COLUMNS (as Claude Code passes it) and keeps a small margin', () => {
  assert.equal(paneWidth({ COLUMNS: '100' }), 97);
  assert.equal(paneWidth({ COLUMNS: '5' }), null);
  assert.equal(paneWidth({}), null);
  assert.equal(paneWidth({ COLUMNS: 'wide' }), null);
});

test('fitParts with no width renders every part', () => {
  const segments = [[{ text: 'a', prio: 100 }, { text: 'b', prio: 10 }], [{ text: 'c', prio: 99 }]];
  assert.equal(fitParts(segments, null), 'a · b │ c');
  assert.equal(fitParts(segments, 5), 'a │ c');
});

// ---- through the CLI: the weekly forecast's free/Pro rule, the preset setting and COLUMNS

function weekData(used, five = 30) {
  return JSON.stringify({
    model: { display_name: 'Opus 5.5' },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.round((NOW + 2 * 3_600_000) / 1000) },
      seven_day: { used_percentage: used, resets_at: Math.round((NOW + 3 * DAY) / 1000) },
    },
  });
}

test('the weekly forecast is free from 70% used and Pro from 20%', () => {
  const free = tempHome();
  freeHome(free.env);
  const io = fakeIo(free.env, { now: NOW }).io;
  assert.doesNotMatch(statusLineFor(weekData(50), ['--no-color'], io), /at reset|out ~\w{3}/);
  assert.match(statusLineFor(weekData(75), ['--no-color'], io), /week 75% · .* · out ~\w{3} /);
  const pro = tempHome();
  grandfatherPro(pro.env);
  const pio = fakeIo(pro.env, { now: NOW }).io;
  assert.match(statusLineFor(weekData(40), ['--no-color'], pio), /week 40% · .* · ~70% at reset/);
  assert.doesNotMatch(statusLineFor(weekData(15), ['--no-color'], pio), /at reset/);
});

test('`line` sets the layout the status line uses; --line overrides it; COLUMNS narrows compact', async () => {
  const { env } = tempHome();
  freeHome(env);
  let fio = fakeIo(env, { now: NOW });
  assert.equal(await run(['line'], fio.io), 0);
  assert.match(fio.text(), /^Status line: compact\n/);
  assert.match(fio.text(), /• compact {2}everything that fits your window/);
  fio = fakeIo(env, { now: NOW });
  assert.equal(await run(['line', 'limits'], fio.io), 0);
  assert.match(fio.text(), /^Status line: limits\. It changes with Claude Code's next reply/);
  assert.equal(JSON.parse(readFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), 'utf8')).line, 'limits');
  const io = fakeIo(env, { now: NOW }).io;
  assert.doesNotMatch(statusLineFor(weekData(41), ['--no-color'], io), /Opus/);
  assert.match(statusLineFor(weekData(41), ['--no-color', '--line', 'full'], io), /^Opus 5\.5 │/);
  assert.match(statusLineFor(weekData(41), ['--no-color', '--line=full'], io), /^Opus 5\.5 │/);
  fio = fakeIo(env, { now: NOW });
  assert.equal(await run(['line', 'minimal'], fio.io), 0);
  assert.match(fio.text(), /^Status line: compact\./);
  fio = fakeIo(env, { now: NOW });
  assert.equal(await run(['line', 'tiny'], fio.io), 1);
  assert.match(fio.err.join(''), /No status line called "tiny"\. Choose: compact, full, limits/);
  // Compact in a narrow pane: Claude Code's COLUMNS.
  const narrow = fakeIo({ ...env, COLUMNS: '40' }, { now: NOW }).io;
  const text = statusLineFor(weekData(41), ['--no-color'], narrow);
  assert.ok(visibleWidth(text) <= 37, text);
});

test('usage says where the week is heading too: the run-out time, or the % at the reset', async () => {
  const { saveState } = await import('../lib/state.js');
  const { env } = tempHome();
  grandfatherPro(env);
  saveState({ v: 1, hits: [], days: [], readings: [{ t: NOW, s: 1, p: 1, m: 'opus', h: 30, hr: NOW + 2 * 3_600_000, w: 40, wr: NOW + 3 * DAY, c: 10 }] }, env);
  let fio = fakeIo(env, { now: NOW });
  await run(['usage'], fio.io);
  assert.match(fio.text(), /At this pace: ~70% at the reset/);
  saveState({ v: 1, hits: [], days: [], readings: [{ t: NOW, s: 1, p: 1, m: 'opus', h: 30, hr: NOW + 2 * 3_600_000, w: 80, wr: NOW + 3 * DAY, c: 10 }] }, env);
  fio = fakeIo(env, { now: NOW });
  await run(['usage'], fio.io);
  assert.match(fio.text(), /At this pace: runs out \w{3} /);
});
