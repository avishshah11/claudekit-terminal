import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chatWeekCost,
  currentPromptCost,
  daysWithoutLimit,
  forecast,
  modelCosts,
  modelFamily,
  promptCosts,
  repliesLeft,
  shortHash,
  weekRecap,
} from '../lib/insights.js';
import { makeFormatters } from '../lib/format.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T = Date.UTC(2026, 11, 3, 10, 0);
const HR = T + 3 * HOUR; // this 5-hour window resets at 1:00 PM UTC
const WR = T + 3 * DAY;

const r = (min, p, h, extra = {}) => ({ t: T + min * MIN, s: 1, p, m: 'opus', h, hr: HR, w: 40, wr: WR, c: null, ...extra });

test('shortHash and modelFamily', () => {
  assert.equal(shortHash(''), 0);
  assert.equal(shortHash(undefined), 0);
  assert.equal(shortHash('abc'), shortHash('abc'));
  assert.notEqual(shortHash('abc'), shortHash('abd'));
  assert.equal(typeof shortHash('x'), 'number');
  assert.equal(modelFamily({ id: 'claude-opus-5-5' }), 'opus');
  assert.equal(modelFamily({ display_name: 'Sonnet 5.5' }), 'sonnet');
  assert.equal(modelFamily({ id: 'something-else' }), 'other');
  assert.equal(modelFamily(undefined), 'other');
});

test('prompt cost: highest reading during the prompt minus the last reading before it', () => {
  const readings = [r(0, 11, 10), r(5, 11, 12), r(10, 22, 15), r(12, 22, 17), r(20, 33, 18)];
  const costs = promptCosts(readings);
  // Prompt 11 has no reading before it in the window: unknown.
  assert.deepEqual(costs.map((c) => [c.p, c.cost]), [[22, 5], [33, 1]]);
  assert.equal(currentPromptCost(readings, r(12, 22, 17)), 5);
  assert.equal(currentPromptCost(readings, r(0, 11, 10)), null);
  assert.equal(currentPromptCost(readings, { ...r(20, 0, 18) }), null);
});

test('prompt cost does not reach across a session reset', () => {
  const readings = [r(0, 11, 90), { ...r(10, 22, 3), hr: HR + 5 * HOUR }];
  assert.deepEqual(promptCosts(readings), []);
});

test('replies left: needs 3 finished prompts on the same model', () => {
  const two = [r(0, 1, 50), r(5, 2, 54), r(10, 3, 58)];
  assert.equal(repliesLeft(two, r(10, 3, 58)), null);
  const four = [r(0, 1, 50), r(5, 2, 54), r(10, 3, 58), r(15, 4, 62), r(20, 5, 64)];
  // Finished prompts 2, 3, 4 cost 4% each; 36% left → 9.
  assert.equal(repliesLeft(four, r(20, 5, 64)), 9);
  const otherModel = four.map((x) => ({ ...x, m: 'sonnet' }));
  assert.equal(repliesLeft(otherModel, r(20, 5, 64)), null);
});

test('model costs: average prompt cost per model with 2+ samples', () => {
  const readings = [r(0, 1, 10), r(5, 2, 14), r(10, 3, 18), { ...r(15, 4, 19), m: 'sonnet' }];
  assert.deepEqual(modelCosts(readings), [{ m: 'opus', avg: 4, n: 2 }]);
});

test('forecast: runs out before the reset at this pace', () => {
  // 30% → 60% in 30 minutes: 40% left takes 40 more minutes, before the 1:00 PM reset.
  const readings = [r(0, 1, 30), r(30, 2, 60)];
  const fc = forecast(readings, r(30, 2, 60), 'h');
  assert.equal(fc.runsOutAt, T + 70 * MIN);
});

test('forecast: lasts when the pace gets you to the reset, or nothing was used', () => {
  assert.deepEqual(forecast([r(0, 1, 30), r(30, 2, 31)], r(30, 2, 31), 'h'), { lasts: true });
  assert.deepEqual(forecast([r(0, 1, 30), r(30, 1, 30)], r(30, 1, 30), 'h'), { lasts: true });
});

test('forecast: needs 10 minutes of readings, and nothing at 100%', () => {
  assert.equal(forecast([r(0, 1, 30), r(5, 2, 40)], r(5, 2, 40), 'h'), null);
  assert.equal(forecast([r(0, 1, 30), r(30, 2, 100)], r(30, 2, 100), 'h'), null);
  assert.equal(forecast([], { t: T, h: null }, 'h'), null);
});

test('forecast: the week uses the last day of readings', () => {
  const w = (hours, used) => ({ t: T + hours * HOUR, s: 1, p: hours + 1, m: 'opus', h: null, hr: null, w: used, wr: WR });
  // 30% a day, 30% left, reset 2 days away: runs out in 1 day.
  const fc = forecast([w(0, 40), w(24, 70)], w(24, 70), 'w');
  assert.equal(fc.runsOutAt, T + 2 * DAY);
  assert.deepEqual(forecast([w(0, 40), w(24, 50)], w(24, 50), 'w'), { lasts: true });
});

test('chat cost: weekly % since the reading before this session started', () => {
  const readings = [
    { ...r(0, 1, 10), s: 7, w: 20 },
    { ...r(10, 2, 12), s: 8, w: 21 },
    { ...r(20, 3, 15), s: 8, w: 25 },
  ];
  assert.equal(chatWeekCost(readings, { ...r(20, 3, 15), s: 8, w: 25 }), 5);
  assert.equal(chatWeekCost(readings, { ...r(0, 1, 10), s: 7, w: 20 }), null);
});

test('days without a limit', () => {
  assert.equal(daysWithoutLimit([], T), null);
  assert.equal(daysWithoutLimit([{ k: '5h', at: T - 5 * DAY, r: T - 4.5 * DAY }], T), 4);
  assert.equal(daysWithoutLimit([{ k: '5h', at: T - HOUR, r: T + HOUR }], T), 0);
});

test('week recap: busiest day, days active, hits', () => {
  const f = makeFormatters({ locale: 'en-US', timeZone: 'UTC' });
  const w = (days, used, p) => ({ t: T - days * DAY, s: 1, p, m: 'opus', h: null, hr: null, w: used, wr: WR });
  const readings = [w(3, 10, 1), w(2.9, 12, 2), w(1, 20, 3), w(0.9, 35, 4), w(0, 36, 5)];
  const hits = [{ k: '5h', at: T - DAY, r: T - DAY + HOUR }, { k: '5h', at: T - 9 * DAY, r: T - 9 * DAY }];
  const recap = weekRecap(readings, hits, T, f.dayKey);
  assert.equal(recap.daysActive, 3);
  assert.deepEqual(recap.busiest, { day: '2026-12-02', used: 23 });
  assert.equal(recap.weekUsed, 36);
  assert.equal(recap.limitHits, 1);
  assert.equal(recap.prompts, 5);
});
