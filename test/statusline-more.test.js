// The parts of the status line added with claudekit-terminal: context, prompt cost, forecast,
// replies left, "back" at a used-up limit, the 90% hint and spend limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatStatusLine, makeFormatters } from '../lib/statusline.js';

const NOW = Date.UTC(2026, 10, 23, 10, 0);
const HOUR = 3600;
const sec = (ms) => Math.floor(ms / 1000);
const { formatTime, formatWeekday } = makeFormatters({ locale: 'en-US', timeZone: 'UTC' });
const plain = { now: NOW, color: false, formatTime, formatWeekday };

const input = (five, extra = {}) =>
  JSON.stringify({
    model: { display_name: 'Opus 5.5' },
    rate_limits: { five_hour: { used_percentage: five, resets_at: sec(NOW) + 3 * HOUR } },
    ...extra,
  });

test('context window percent sits next to the model', () => {
  assert.equal(formatStatusLine(input(10, { context_window: { used_percentage: 45 } }), plain), 'Opus 5.5 · ctx 45% │ 5h 10% · resets 1:00 PM');
  assert.equal(formatStatusLine(input(10, { context_window: { used_percentage: null } }), plain), 'Opus 5.5 │ 5h 10% · resets 1:00 PM');
  const colored = formatStatusLine(input(10, { context_window: { used_percentage: 92 } }), { ...plain, color: true });
  assert.match(colored, /ctx \x1b\[31m92%\x1b\[0m/);
});

test('prompt cost, forecast and replies left', () => {
  const insights = { promptCost: 3.2, forecast: { runsOutAt: NOW + 2 * 3600_000 }, repliesLeft: 6 };
  assert.equal(
    formatStatusLine(input(62), { ...plain, insights }),
    'Opus 5.5 │ 5h 62% +3% · resets 1:00 PM · out ~12:00 PM · ~6 replies left',
  );
  assert.equal(formatStatusLine(input(30), { ...plain, insights: { promptCost: 0.3, repliesLeft: 6 } }), 'Opus 5.5 │ 5h 30% +<1% · resets 1:00 PM');
  assert.equal(formatStatusLine(input(15), { ...plain, insights }), 'Opus 5.5 │ 5h 15% +3% · resets 1:00 PM');
  assert.equal(formatStatusLine(input(60), { ...plain, insights: { repliesLeft: 1 } }), 'Opus 5.5 │ 5h 60% · resets 1:00 PM · ~1 reply left');
  assert.equal(formatStatusLine(input(60), { ...plain, insights: { forecast: { lasts: true }, promptCost: 0 } }), 'Opus 5.5 │ 5h 60% · resets 1:00 PM');
});

test('a used-up session says when Claude is back', () => {
  const insights = { promptCost: 3, forecast: { runsOutAt: NOW }, repliesLeft: 0 };
  assert.equal(formatStatusLine(input(100), { ...plain, insights }), 'Opus 5.5 │ 5h 100% · back 1:00 PM');
});

test('90%+ shows the /ck-handoff hint when it is installed', () => {
  assert.equal(formatStatusLine(input(91), { ...plain, handoffHint: true }), 'Opus 5.5 │ 5h 91% · resets 1:00 PM │ near limit: /ck-handoff');
  assert.equal(formatStatusLine(input(91), plain), 'Opus 5.5 │ 5h 91% · resets 1:00 PM');
  assert.equal(formatStatusLine(input(100), { ...plain, handoffHint: true }), 'Opus 5.5 │ 5h 100% · back 1:00 PM');
});

test('spend limit, with its dollar cap when given', () => {
  const raw = JSON.stringify({
    model: { display_name: 'Opus' },
    rate_limits: { spend_limit: { used_percentage: 62.8, resets_at: sec(NOW) + 20 * 24 * HOUR, used_usd: 314.12, limit_usd: 500 } },
  });
  assert.equal(formatStatusLine(raw, plain), 'Opus │ spend 63% of $500');
});

test('bad insights never break the line', () => {
  for (const insights of [null, 'x', { promptCost: NaN, forecast: { runsOutAt: 'soon' }, repliesLeft: Infinity }]) {
    assert.equal(formatStatusLine(input(62), { ...plain, insights }), 'Opus 5.5 │ 5h 62% · resets 1:00 PM');
  }
});
