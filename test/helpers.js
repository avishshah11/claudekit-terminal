// Shared test helpers: a temp home with fake Claude Code chats, and a fake io for cli.run().

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeFormatters } from '../lib/format.js';

export function tempHome() {
  const root = mkdtempSync(join(tmpdir(), 'ck-terminal-'));
  const env = {
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, '.claude'),
    CLAUDEKIT_HOME: join(root, '.claudekit'),
    // Never production: an address nothing listens on, in case anything slips past the fake fetch.
    CLAUDEKIT_API: 'http://127.0.0.1:9',
  };
  return { root, env };
}

const T0 = Date.UTC(2026, 11, 3, 10, 0);

/** Transcript lines the way Claude Code writes them (only the fields ClaudeKit reads). */
export function chatEntries({ cwd = '/work/shop', title = null, turns = [['Hello', 'Hi there']], sessionId = 's1' } = {}) {
  const lines = [];
  let t = T0;
  const stamp = () => new Date((t += 60_000)).toISOString();
  lines.push({ type: 'user', isMeta: true, cwd, sessionId, timestamp: stamp(), message: { role: 'user', content: '<local-command-caveat>ignore</local-command-caveat>' } });
  for (const [prompt, reply, tools = []] of turns) {
    lines.push({ type: 'user', cwd, sessionId, gitBranch: 'main', timestamp: stamp(), message: { role: 'user', content: prompt } });
    for (const tool of tools) {
      lines.push({ type: 'assistant', cwd, sessionId, timestamp: stamp(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', name: tool, input: {} }] } });
      lines.push({ type: 'user', cwd, sessionId, timestamp: stamp(), toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', content: 'secret tool output' }] } });
    }
    lines.push({ type: 'assistant', cwd, sessionId, timestamp: stamp(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: reply }] } });
  }
  if (title) lines.push({ type: 'custom-title', customTitle: title, sessionId });
  return lines;
}

export function writeChat(env, { folder = '-work-shop', id = 'aaaa1111-0000-0000-0000-000000000000', ...opts } = {}) {
  const dir = join(env.CLAUDE_CONFIG_DIR, 'projects', folder);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${chatEntries({ sessionId: id, ...opts }).map((e) => JSON.stringify(e)).join('\n')}\n`);
  return path;
}

/** A fake io: captures output, fixed clock in UTC, no real spawning or sleeping. */
export function fakeIo(env, { cwd = '/work/shop', now = T0 + 3_600_000, stdin = null, routes = {} } = {}) {
  const out = [];
  const err = [];
  const spawned = [];
  const fetched = [];
  const opened = [];
  const notified = [];
  const slept = [];
  const io = {
    env,
    cwd,
    now: () => now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    color: false,
    stdinIsTTY: stdin === null,
    readStdin: async () => stdin ?? '',
    spawn: (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      const handlers = {};
      const child = { on: (event, fn) => ((handlers[event] = fn), child) };
      setImmediate(() => handlers.exit?.(0));
      return child;
    },
    sleep: async (ms) => {
      slept.push(ms);
    },
    notify: (title, message) => notified.push({ title, message }),
    self: { run: 'claudekit-terminal', say: 'claudekit-terminal' },
    formatters: makeFormatters({ locale: 'en-US', timeZone: 'UTC' }),
    // A fake network: records every call, answers from `routes` (url substring → JSON), else 404.
    fetch: async (url, init = {}) => {
      fetched.push({ url, body: init.body ? JSON.parse(init.body) : null });
      const hit = Object.entries(routes).find(([part]) => url.includes(part));
      const value = hit ? (typeof hit[1] === 'function' ? hit[1](url, init) : hit[1]) : null;
      return { ok: Boolean(value), status: value ? 200 : 404, json: async () => value ?? {} };
    },
    openUrl: (url) => (opened.push(url), true),
    // No flushInBackground: commands then send their counts in the foreground, so tests can see them
    // (test/line-check-042.test.js covers the background job).
    // 0.4.2: setup's run of the status line, without a real shell (test/line-check-042.test.js runs a real one).
    checkLine: () => ({ ok: true }),
  };
  return { io, out, err, spawned, notified, slept, fetched, opened, text: () => out.join('\n') };
}

export { T0 };

/** Pro for a test home: grandfathered (as an existing user) until well after the fake clock. */
export function grandfatherPro(env, extra = {}) {
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), JSON.stringify({
    id: `ckt_${'b'.repeat(32)}`,
    created: new Date(T0 - 30 * 86_400_000).toISOString(),
    grandfatherUntil: '2027-01-31T23:59:59.000Z',
    noticeShown: { telemetry: true, grandfather: true },
    hints: {},
    ...extra,
  }));
}

/** A free test home whose notices were already shown. */
export function freeHome(env, extra = {}) {
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'terminal.json'), JSON.stringify({
    id: `ckt_${'c'.repeat(32)}`,
    created: new Date(T0 - 86_400_000).toISOString(),
    grandfatherUntil: null,
    noticeShown: { telemetry: true },
    hints: {},
    ...extra,
  }));
}

/** ClaudeKit set up in this test home (its hooks only exist after setup): installed.json, as setup writes it. */
export function markSetUp(env, command = 'claudekit-terminal') {
  mkdirSync(env.CLAUDEKIT_HOME, { recursive: true });
  writeFileSync(join(env.CLAUDEKIT_HOME, 'installed.json'), JSON.stringify({ v: 1, skills: {}, previousStatusLine: null, command, say: command }));
}
