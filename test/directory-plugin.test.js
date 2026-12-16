// The directory-safe plugin in plugin/ (Dec 11 2026): the Claude plugin directory takes only Markdown,
// JSON and images from organizations that aren't Verified (no hooks, no bin/, no scripts). Its skills
// have Claude run the published npm command instead. These checks keep it that way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs } from '../lib/cli.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'plugin');
const files = [];
(function walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(relative(dir, p).split('\\').join('/'));
  }
})(dir);

test('only Markdown, JSON, an image and the licence: no hooks, no bin/, no scripts', () => {
  for (const f of files) {
    assert.ok(['.md', '.json', '.png'].includes(extname(f)) || f === 'LICENSE', `not allowed in the directory: ${f}`);
    assert.doesNotMatch(f, /^(hooks|bin|lib|scripts)\//, f);
    assert.notEqual(f, 'package.json');
  }
  assert.ok(files.includes('.claude-plugin/plugin.json'));
  assert.ok(files.includes('.claude-plugin/icon.png'));
  const kb = files.filter((f) => !f.endsWith('.png')).reduce((n, f) => n + statSync(join(dir, f)).size, 0) / 1024;
  assert.ok(kb < 500, `text files are ${kb} KiB (the directory allows 500)`);
});

test('the manifest matches the full plugin and the npm version, with no extra fields', () => {
  const lite = JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8'));
  const full = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(lite.name, full.name);
  assert.equal(lite.description, full.description);
  assert.ok(lite.description.length <= 200);
  // The launchers pin an exact npm version (the directory's checklist). While a plugin version is under review
  // (from Dec 15) the plugin can't move, so npm may be ahead: the pin is a version npm had, never
  // newer than this package, and the plugin's own version is at least the pin.
  const pinned = readFileSync(join(dir, 'skills', 'setup', 'SKILL.md'), 'utf8').match(/claudekit-terminal@(\d+\.\d+\.\d+)/)?.[1];
  assert.ok(pinned, 'the setup skill pins a version');
  const n = (v) => v.split('.').map(Number).reduce((a, x) => a * 1000 + x, 0);
  assert.ok(n(pinned) <= n(pkg.version), `pin ${pinned} <= package ${pkg.version}`);
  assert.ok(n(lite.version) >= n(pinned), `plugin ${lite.version} >= pin ${pinned}`);
  assert.deepEqual(Object.keys(lite).sort(), ['author', 'description', 'displayName', 'documentationUrl', 'homepage', 'keywords', 'license', 'name', 'privacyPolicyUrl', 'repository', 'supportUrl', 'termsOfServiceUrl', 'version']);
  assert.equal(lite.displayName, full.displayName);
  assert.equal(lite.hooks, undefined);
});

const SKILLS = { setup: ['setup', ['ref', 'chain']], usage: ['usage', []], remove: ['remove', []] };

test('each skill: typed only by the person, its command in a code block, with flags the CLI really takes', () => {
  for (const [name, [command, flags]] of Object.entries(SKILLS)) {
    // A Windows checkout may have CRLF line endings.
    const text = readFileSync(join(dir, 'skills', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: .+\\ndisable-model-invocation: true\\n---\\n`), name);
    assert.doesNotMatch(text, /^allowed-tools:|^!|^hooks:|mcpServers/m, `${name}: no tool grants, shell lines or hooks`);
    const blocks = [...text.matchAll(/```bash\n([^`]+)```/g)].map((m) => m[1].trim());
    assert.equal(blocks.length, 1, `${name}: one command`);
    const outside = text.replace(/```bash\n[^`]+```/g, '');
    assert.doesNotMatch(outside, /npx /, `${name}: no command outside the code block`);
    const [npx, y, pkg, cmd, ...rest] = blocks[0].split(/\s+/);
    assert.deepEqual([npx, y, pkg.replace(/@\d+\.\d+\.\d+$/, ''), cmd], ['npx', '-y', 'claudekit-terminal', command], name);
    assert.match(pkg, /^claudekit-terminal@\d+\.\d+\.\d+$/, `${name}: an exact version (the directory's checklist)`);
    const { flags: given, words } = parseArgs(rest, ['ref']);
    assert.deepEqual(Object.keys(given).sort(), [...flags].sort(), name);
    assert.deepEqual(words, []);
    if (given.ref) assert.equal(given.ref, 'plugin');
  }
});

test('the CLI has every command the skills run (setup, usage, remove) and takes --ref and --chain', () => {
  const cli = readFileSync(join(root, 'lib', 'cli.js'), 'utf8');
  for (const command of ['setup', 'usage', 'remove']) assert.match(cli, new RegExp(`^ {2}${command}: \\w+Command,`, 'm'), command);
  assert.match(cli, /parseArgs\(argv, \['packs', 'command', 'key', 'ref'\]\)/);
  assert.match(cli, /flags\.chain === true/);
});
