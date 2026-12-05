import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { addReading, emptyState, historyEnabled, latestReading, loadState, readingFromInput, recordReading } from '../lib/state.js';
import { usagePath } from '../lib/paths.js';
import { tempHome } from './helpers.js';

const NOW = Date.UTC(2026, 11, 3, 10, 0);
const sec = (ms) => Math.floor(ms / 1000);

function data(five = 42.25, week = 61, extra = {}) {
  return {
    session_id: 'session-secret-id',
    prompt_id: 'prompt-secret-id',
    transcript_path: '/Users/me/.claude/projects/x/secret.jsonl',
    cwd: '/Users/me/top-secret-project',
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    context_window: { used_percentage: 12 },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: sec(NOW) + 3600 },
      seven_day: { used_percentage: week, resets_at: sec(NOW) + 86400 },
    },
    ...extra,
  };
}

test('a reading keeps numbers only: no ids, paths or names', () => {
  const reading = readingFromInput(data(), NOW);
  assert.equal(reading.h, 42.3);
  assert.equal(reading.w, 61);
  assert.equal(reading.hr, (sec(NOW) + 3600) * 1000);
  assert.equal(reading.m, 'opus');
  assert.equal(reading.c, 12);
  assert.equal(typeof reading.s, 'number');
  assert.equal(typeof reading.p, 'number');
  const text = JSON.stringify(reading);
  for (const secret of ['session-secret-id', 'prompt-secret-id', 'secret.jsonl', 'top-secret-project', 'Opus 5.5']) {
    assert.ok(!text.includes(secret), `reading must not contain ${secret}`);
  }
});

test('expired windows and missing limits read as null', () => {
  const r = readingFromInput(data(10, 10, { rate_limits: { five_hour: { used_percentage: 10, resets_at: sec(NOW) - 5 } } }), NOW);
  assert.equal(r.h, null);
  assert.equal(r.w, null);
});

test('addReading skips unchanged readings for 10 minutes, keeps 8 days, notes limit hits once', () => {
  let state = emptyState();
  state = addReading(state, readingFromInput(data(), NOW));
  state = addReading(state, readingFromInput(data(), NOW + 60_000));
  assert.equal(state.readings.length, 1);
  state = addReading(state, readingFromInput(data(), NOW + 11 * 60_000));
  assert.equal(state.readings.length, 2);
  state = addReading(state, readingFromInput(data(100), NOW + 12 * 60_000));
  state = addReading(state, readingFromInput(data(100), NOW + 30 * 60_000));
  assert.equal(state.hits.length, 1);
  assert.equal(state.hits[0].k, '5h');
  const later = NOW + 9 * 86_400_000;
  state = addReading(state, readingFromInput(data(5, 5, { rate_limits: { five_hour: { used_percentage: 5, resets_at: sec(later) + 3600 } } }), later));
  assert.equal(state.readings.length, 1);
});

test('no limits in the input (API key users): nothing is kept', () => {
  const state = addReading(emptyState(), readingFromInput({ model: { id: 'x' } }, NOW));
  assert.equal(state.readings.length, 0);
  assert.equal(latestReading(state), null);
});

test('recordReading writes ~/.claudekit/usage.json and loads it back', () => {
  const { env } = tempHome();
  recordReading(data(), NOW, env);
  const saved = JSON.parse(readFileSync(usagePath(env), 'utf8'));
  assert.equal(saved.readings.length, 1);
  assert.equal(loadState(env).readings[0].h, 42.3);
  assert.ok(!readFileSync(usagePath(env), 'utf8').includes('secret'));
});

test('a broken usage file starts over instead of failing', () => {
  const { env } = tempHome();
  assert.deepEqual(loadState(env), emptyState());
});

test('--no-history and CLAUDEKIT_NO_HISTORY turn the file off', () => {
  assert.equal(historyEnabled([], {}), true);
  assert.equal(historyEnabled(['--no-history'], {}), false);
  assert.equal(historyEnabled([], { CLAUDEKIT_NO_HISTORY: '1' }), false);
  assert.equal(historyEnabled([], { CLAUDEKIT_NO_HISTORY: '0' }), true);
});
