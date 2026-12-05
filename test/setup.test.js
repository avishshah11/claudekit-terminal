import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { addSessionEndHook, applyStatusLine, hasOurHook, removeOurHooks, removeStatusLine } from '../lib/settings.js';
import { remove, selfCommand, setup } from '../lib/setup.js';
import { coreSkills, limitSaverSkills, packSkills, PACK_IDS, skillBody } from '../lib/skills.js';
import { tempHome } from './helpers.js';

const RUN = { run: 'claudekit-terminal', say: 'claudekit-terminal' };
const settingsFile = (env) => join(env.CLAUDE_CONFIG_DIR, 'settings.json');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

test('status line: added, migrated from claudekit-statusline, someone else\'s kept unless forced', () => {
  assert.deepEqual(applyStatusLine({}, 'ck statusline').settings.statusLine, { type: 'command', command: 'ck statusline' });
  const old = applyStatusLine({ statusLine: { type: 'command', command: 'npx -y claudekit-statusline', padding: 1 } }, 'claudekit-terminal statusline');
  assert.deepEqual(old.settings.statusLine, { type: 'command', command: 'claudekit-terminal statusline', padding: 1 });
  assert.equal(old.previous, null);
  const theirs = { type: 'command', command: '~/my-line.sh' };
  const kept = applyStatusLine({ statusLine: theirs }, 'claudekit-terminal statusline');
  assert.equal(kept.changed, false);
  assert.deepEqual(kept.kept, theirs);
  const forced = applyStatusLine({ statusLine: theirs }, 'claudekit-terminal statusline', { force: true });
  assert.deepEqual(forced.previous, theirs);
  assert.deepEqual(removeStatusLine(forced.settings, theirs).settings.statusLine, theirs);
  assert.equal(removeStatusLine({ statusLine: theirs }, null).changed, false);
});

test('hooks: add once, remove only ours', () => {
  const others = { hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'other-tool end' }] }], Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'x' }] }] } };
  const added = addSessionEndHook(others, 'claudekit-terminal backup --quiet');
  assert.equal(added.changed, true);
  assert.equal(hasOurHook(added.settings), true);
  assert.equal(addSessionEndHook(added.settings, 'claudekit-terminal backup --quiet').changed, false);
  const removed = removeOurHooks(added.settings);
  assert.deepEqual(removed.settings, others);
  const onlyOurs = removeOurHooks(addSessionEndHook({}, 'npx -y claudekit-terminal backup --quiet').settings);
  assert.deepEqual(onlyOurs.settings, {});
});

test('setup writes the status line and /ck- commands, keeps other settings, saves a backup', () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(settingsFile(env), JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: 'npx -y claudekit-statusline' } }));
  const result = setup(env, RUN);
  const settings = readJson(settingsFile(env));
  assert.equal(settings.model, 'opus');
  assert.equal(settings.statusLine.command, 'claudekit-terminal statusline');
  assert.ok(existsSync(`${settingsFile(env)}.claudekit-backup`));
  assert.equal(result.written.length, 4 + 4 + 10);
  const handoff = readFileSync(join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-handoff', 'SKILL.md'), 'utf8');
  assert.match(handoff, /^---\ndescription: ".+"\ndisable-model-invocation: true\n---\n/);
  assert.ok(handoff.includes(join(env.CLAUDEKIT_HOME, 'briefs')));
  assert.ok(handoff.includes('claudekit-terminal brief --start'));
  // Running it again changes nothing that matters.
  const again = setup(env, RUN);
  assert.equal(again.written.length, 18);
  assert.equal(again.skipped.length, 0);
});

test('setup with no settings file creates one; packs and auto backup are options', () => {
  const { env } = tempHome();
  const result = setup(env, { ...RUN, packs: ['agents', 'marketing'], autoBackup: true });
  assert.equal(result.written.length, 4 + 4 + 20);
  assert.equal(result.autoBackup, true);
  assert.equal(readJson(settingsFile(env)).hooks.SessionEnd[0].hooks[0].command, 'claudekit-terminal backup --quiet');
  assert.ok(!existsSync(`${settingsFile(env)}.claudekit-backup`));
});

test('setup refuses a broken settings.json and leaves it alone', () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(settingsFile(env), '{ "model": "opus", ');
  assert.throws(() => setup(env, RUN), /isn't valid JSON/);
  assert.equal(readFileSync(settingsFile(env), 'utf8'), '{ "model": "opus", ');
});

test('your own ck- command is never overwritten or removed', () => {
  const { env } = tempHome();
  const mine = join(env.CLAUDE_CONFIG_DIR, 'skills', 'ck-pin');
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, 'SKILL.md'), 'mine');
  const result = setup(env, RUN);
  assert.deepEqual(result.skipped, ['ck-pin']);
  remove(env);
  assert.equal(readFileSync(join(mine, 'SKILL.md'), 'utf8'), 'mine');
});

test('remove takes out what setup added and puts a replaced status line back', () => {
  const { env } = tempHome();
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const theirs = { type: 'command', command: '~/my-line.sh' };
  writeFileSync(settingsFile(env), JSON.stringify({ model: 'opus', statusLine: theirs }));
  setup(env, { ...RUN, force: true, autoBackup: true });
  const result = remove(env);
  assert.equal(result.settingsChanged, true);
  assert.deepEqual(readJson(settingsFile(env)), { model: 'opus', statusLine: theirs });
  assert.deepEqual(readdirSync(join(env.CLAUDE_CONFIG_DIR, 'skills')), []);
  assert.ok(existsSync(env.CLAUDEKIT_HOME));
  remove(env, { all: true });
  assert.ok(!existsSync(env.CLAUDEKIT_HOME));
});

test('every command name is unique and every file has front matter', () => {
  const all = [...coreSkills({ briefsDir: '/b', pinsDir: '/p' }), ...limitSaverSkills(), ...PACK_IDS.flatMap((id) => packSkills(id))];
  const names = all.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  for (const skill of all) {
    assert.match(skill.name, /^ck-[a-z0-9-]+$/);
    assert.match(skill.content, /^---\ndescription: "[^\n]+"\n(argument-hint: "[^\n]+"\n)?(allowed-tools: "[^\n]+"\n)?disable-model-invocation: true\n---\n\n/);
    assert.ok(skillBody(skill.content).length > 20);
  }
  assert.throws(() => packSkills('nope'), /No pack called "nope"/);
});

test('selfCommand: setup\'s own copy runs by its path but tells people to type npx', () => {
  assert.deepEqual(selfCommand('/home/me/.claudekit/app/bin/claudekit-terminal.js'), { run: 'node "/home/me/.claudekit/app/bin/claudekit-terminal.js"', say: 'npx claudekit-terminal' });
});

test('selfCommand: npx, installed, or from source', () => {
  assert.deepEqual(selfCommand('/Users/me/.npm/_npx/123/node_modules/claudekit-terminal/bin/claudekit-terminal.js'), { run: 'npx -y claudekit-terminal', say: 'npx claudekit-terminal' });
  assert.deepEqual(selfCommand('/usr/local/lib/node_modules/claudekit-terminal/bin/claudekit-terminal.js'), { run: 'claudekit-terminal', say: 'claudekit-terminal' });
  assert.match(selfCommand('/src/terminal/bin/claudekit-terminal.js').run, /^node "\/src\/terminal\/bin\/claudekit-terminal\.js"$/);
});
