// The warning before Claude Code deletes chats, and the 90-day daily summaries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expiringChats, expiryLine, retention } from '../lib/cleanup.js';
import { run, statusLineFor } from '../lib/cli.js';
import { addReading, emptyState, readingFromInput, saveState } from '../lib/state.js';
import { T0, fakeIo, freeHome, tempHome, writeChat } from './helpers.js';

const DAY = 86_400_000;
const NOW = T0 + 3_600_000;

function age(path, days) {
  const t = (NOW - days * DAY) / 1000;
  utimesSync(path, t, t);
}

test('retention: cleanupPeriodDays from settings, 30 by default', () => {
  const { env } = tempHome();
  assert.deepEqual(retention(env), { days: 30, desktopDays: null });
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 14, desktopSessionCleanupPeriodDays: 60 }));
  assert.deepEqual(retention(env), { days: 14, desktopDays: 60 });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 0 }));
  assert.equal(retention(env).days, 30);
});

test('counts chats due within 3 days; skips Desktop sessions, fresh chats and backed-up copies', () => {
  const { env, root } = tempHome();
  const soon = writeChat(env, { id: 'aaaa1111-soon', folder: '-a' });
  age(soon, 28);
  const fresh = writeChat(env, { id: 'bbbb2222-fresh', folder: '-b' });
  age(fresh, 10);
  const desktop = writeChat(env, { id: 'cccc3333-desk', folder: '-c' });
  appendFileSync(desktop, `${JSON.stringify({ type: 'user', entrypoint: 'claude-desktop', message: { content: 'x' } })}\n`);
  age(desktop, 29);
  const saved = writeChat(env, { id: 'dddd4444-kept', folder: '-d' });
  age(saved, 29);
  const backup = join(root, 'claudekit-backup');
  mkdirSync(join(backup, 'shop'), { recursive: true });
  writeFileSync(join(backup, 'shop', 'kept.md'), '# kept');
  const st = statSync(saved);
  writeFileSync(join(backup, '.claudekit-backup.json'), JSON.stringify({ v: 1, chats: { 'dddd4444-kept': { size: st.size, mtimeMs: st.mtimeMs, file: 'shop/kept.md' } } }));

  const found = expiringChats(env, NOW);
  assert.equal(found.count, 1);
  assert.equal(found.days, 30);
  assert.match(expiryLine(found, 'claudekit-terminal'), /^1 chat will be deleted by Claude Code in the next 3 days \(it keeps 30 days\)\. `claudekit-terminal backup` keeps it \(Pro\), or raise "cleanupPeriodDays"/);
  assert.match(expiryLine({ count: 2, days: 14 }, 'x'), /^2 chats will be deleted by Claude Code in the next 3 days \(it keeps 14 days\)\. `x backup` keeps them \(Pro\)/);
  assert.equal(expiryLine({ count: 0 }, 'x'), '');

  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ desktopSessionCleanupPeriodDays: 30 }));
  assert.equal(expiringChats(env, NOW).count, 2, 'a Desktop age limit counts Desktop chats too');
});

test('the status line says so once a day (its first hour), files checked at most hourly', () => {
  const { env } = tempHome();
  freeHome(env);
  const chat = writeChat(env, { id: 'aaaa1111-soon', folder: '-a' });
  age(chat, 29);
  const input = JSON.stringify({ model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + 3_600_000) / 1000) } } });
  const line = (at) => statusLineFor(input, ['--no-color'], fakeIo(env, { now: at }).io);
  assert.match(line(NOW), /│ Claude Code deletes 1 chat ≤3d$/);
  const second = writeChat(env, { id: 'bbbb2222-soon', folder: '-b' });
  age(second, 29);
  assert.match(line(NOW + 60_000), /deletes 1 chat ≤3d$/, 'cached for the hour');
  assert.doesNotMatch(line(NOW + 61 * 60_000), /deletes/, 'once a day');
  assert.match(line(NOW + DAY), /deletes 2 chats ≤3d$/, 'the next day');
});

test('usage warns once a day; a backup soon after counts as backup_warning', async () => {
  const { env } = tempHome();
  freeHome(env);
  age(writeChat(env, { id: 'aaaa1111-soon', folder: '-a' }), 29);
  saveState({ v: 1, readings: [{ t: NOW, s: 1, p: 1, m: 'opus', h: 10, hr: NOW + 3_600_000, w: 5, wr: NOW + 3 * DAY, c: 5 }], hits: [] }, env);
  let f = fakeIo(env, { now: NOW });
  await run(['usage'], f.io);
  assert.match(f.text(), /1 chat will be deleted by Claude Code in the next 3 days/);
  f = fakeIo(env, { now: NOW + 60_000 });
  await run(['usage'], f.io);
  assert.doesNotMatch(f.text(), /will be deleted/, 'once a day');
  f = fakeIo(env, { now: NOW + 120_000 });
  assert.equal(await run(['backup'], f.io), 4);
  f = fakeIo(env, { now: NOW + 180_000 });
  await run(['__flush'], f.io);
  assert.ok(f.fetched.flatMap((x) => x.body.events).some((e) => e.e === 'pro_gate' && e.d === 'backup_warning'));
});

test('daily summaries: peak %, limit hits, kept 90 days', () => {
  const at = (days, five, week = 20) => ({
    session_id: 's', prompt_id: `p${days}${five}`, model: { id: 'claude-opus-5-5' },
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.floor((T0 + days * DAY + 3_600_000) / 1000) },
      seven_day: { used_percentage: week, resets_at: Math.floor((T0 + days * DAY + 5 * DAY) / 1000) },
    },
  });
  let state = emptyState();
  for (const [days, five] of [[0, 30], [0.01, 70], [0.02, 100], [1, 40]]) state = addReading(state, readingFromInput(at(days, five), T0 + days * DAY));
  assert.equal(state.days.length, 2);
  assert.deepEqual({ h: state.days[0].h, hits: state.days[0].hits }, { h: 100, hits: 1 });
  assert.deepEqual({ h: state.days[1].h, hits: state.days[1].hits }, { h: 40, hits: 0 });
  state = addReading(state, readingFromInput(at(120, 10), T0 + 120 * DAY));
  assert.equal(state.days.length, 1, 'older than 90 days is dropped');
  assert.ok(!JSON.stringify(state.days).match(/[a-z]{6,}/), 'numbers and dates only');
});
