import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  forEachLine,
  listSessions,
  parseTurns,
  pickSession,
  promptText,
  readSession,
  searchSessions,
  sessionFromEntries,
  toJson,
  toMarkdown,
  toReference,
  toText,
} from '../lib/transcripts.js';
import { chatEntries, tempHome, writeChat } from './helpers.js';

test('prompts are what the person typed: no tool results, meta lines or reminders', () => {
  assert.equal(promptText({ type: 'user', message: { content: 'Fix the bug' } }), 'Fix the bug');
  assert.equal(promptText({ type: 'user', isMeta: true, message: { content: 'x' } }), null);
  assert.equal(promptText({ type: 'user', toolUseResult: {}, message: { content: [{ type: 'tool_result' }] } }), null);
  assert.equal(promptText({ type: 'user', message: { content: [{ type: 'text', text: 'Hi <system-reminder>secret</system-reminder>' }] } }), 'Hi');
  assert.equal(promptText({ type: 'user', message: { content: '<command-name>/review</command-name><command-args>src/a.ts</command-args>' } }), '/review src/a.ts');
  assert.equal(promptText({ type: 'user', message: { content: '<local-command-stdout>ok</local-command-stdout>' } }), null);
  assert.equal(promptText({ type: 'user', isSidechain: true, message: { content: 'sub' } }), null);
});

test('a session: turns, replies, tools, title, folder', () => {
  const s = sessionFromEntries(chatEntries({ title: 'Checkout fix', turns: [['Fix checkout', 'Done.', ['Read', 'Edit', 'Edit']], ['Thanks', 'Welcome']] }), { id: 'abc' });
  assert.equal(s.title, 'Checkout fix');
  assert.equal(s.project, 'shop');
  assert.equal(s.branch, 'main');
  assert.equal(s.turns.length, 2);
  assert.deepEqual(s.turns[0].tools, { Read: 1, Edit: 2 });
  assert.equal(s.turns[0].reply, 'Done.');
  assert.equal(s.turns[0].model, 'claude-opus-5-5');
  const noTitle = sessionFromEntries(chatEntries({ turns: [['  Make the\nlogin page faster please  ', 'ok']] }));
  assert.equal(noTitle.title, 'Make the login page faster please');
});

test('Markdown, text, JSON and reference exports', () => {
  const s = sessionFromEntries(chatEntries({ title: 'T', turns: [['Q1', 'A1', ['Bash']], ['Q2', 'A2']] }), { id: 'abc' });
  const md = toMarkdown(s);
  assert.match(md, /^# T\n/);
  assert.match(md, /## 1\. You\n\nQ1\n\n## 1\. Claude \(claude-opus-5-5\)\n\nA1\n\n_Tools used: Bash_/);
  assert.ok(!md.includes('secret tool output'));
  assert.ok(!md.includes('hmm'), 'thinking is left out');
  assert.match(toText(s), /You \(2\):\nQ2\n\nClaude:\nA2/);
  const json = JSON.parse(toJson(s, [s.turns[1]]));
  assert.equal(json.turns.length, 1);
  assert.equal(json.turns[0].prompt, 'Q2');
  assert.match(toReference(s), /^Use this reference chat as context: T\n\n<reference_chat>\n# T[\s\S]*<\/reference_chat>\n$/);
});

test('parseTurns', () => {
  assert.equal(parseTurns(''), null);
  assert.deepEqual([...parseTurns('3-5')], [3, 4, 5]);
  assert.deepEqual([...parseTurns('1-2, 7,5-4')], [1, 2, 7, 4, 5]);
  assert.throws(() => parseTurns('a-b'), /Turns look like/);
});

test('list, pick and read sessions from ~/.claude/projects', () => {
  const { env } = tempHome();
  writeChat(env, { id: 'aaaa1111-x', title: 'Shop checkout', folder: '-work-shop' });
  writeChat(env, { id: 'bbbb2222-x', title: 'Blog draft', folder: '-work-blog', cwd: '/work/blog' });
  const files = listSessions(env);
  assert.equal(files.length, 2);
  assert.equal(pickSession(files, '', '/work/shop').file.id, 'aaaa1111-x');
  assert.equal(pickSession(files, 'latest', '/work/blog').file.id, 'bbbb2222-x');
  assert.match(pickSession(files, '', '/elsewhere').note, /newest chat/);
  assert.equal(pickSession(files, 'bbbb', '/work/shop').file.id, 'bbbb2222-x');
  assert.equal(pickSession(files, 'blog DRAFT', '/work/shop').file.id, 'bbbb2222-x');
  assert.equal(pickSession(files, 'nothing like this', '/work/shop'), null);
  assert.equal(readSession(files.find((f) => f.id === 'aaaa1111-x')).title, 'Shop checkout');
  assert.deepEqual(listSessions({ CLAUDE_CONFIG_DIR: '/no/such/dir' }), []);
});

test('search finds every word, in prompts or replies, with a snippet', () => {
  const { env } = tempHome();
  writeChat(env, { id: 'aaaa1111-x', turns: [['Why is the Stripe webhook failing?', 'The webhook secret is wrong.']] });
  writeChat(env, { id: 'bbbb2222-x', folder: '-work-blog', turns: [['Write a post', 'Here is a post about webhooks in general']] });
  const results = searchSessions(listSessions(env), 'stripe WEBHOOK');
  assert.equal(results.length, 1);
  assert.equal(results[0].session.id, 'aaaa1111-x');
  assert.equal(results[0].hits[0].where, 'prompt');
  assert.match(results[0].hits[0].snippet, /Stripe webhook/);
  assert.deepEqual(searchSessions(listSessions(env), 'secret tool output'), [], 'tool output is not searched');
  assert.deepEqual(searchSessions(listSessions(env), '   '), []);
});

test('forEachLine reads big files across chunk edges, multi-byte text included', () => {
  const { root } = tempHome();
  const path = join(root, 'big.jsonl');
  const line = `{"t":"${'é'.repeat(1000)}"}`;
  writeFileSync(path, Array.from({ length: 3000 }, () => line).join('\n'));
  let count = 0;
  let bad = 0;
  forEachLine(path, (l) => {
    count += 1;
    if (l !== line) bad += 1;
  });
  assert.equal(count, 3000);
  assert.equal(bad, 0);
});
