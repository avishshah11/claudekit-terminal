// Reads Claude Code's own chat files (~/.claude/projects/<folder>/<session id>.jsonl) on this
// computer: list, read, search and turn them into Markdown, text or JSON. Read only: ClaudeKit
// never changes these files. They can be hundreds of MB, so they are read in chunks.

import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { oneLine } from './format.js';
import { projectFolderName, projectsDir } from './paths.js';

const CHUNK = 1 << 22; // 4 MB

/** Call fn for every line of a file; fn returning false stops early. */
export function forEachLine(path, fn) {
  const fd = openSync(path, 'r');
  const buf = Buffer.alloc(CHUNK);
  const decoder = new StringDecoder('utf8');
  let rest = '';
  try {
    let n;
    while ((n = readSync(fd, buf, 0, CHUNK, null)) > 0) {
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop();
      for (const line of lines) if (fn(line) === false) return;
    }
    rest += decoder.end();
    if (rest) fn(rest);
  } finally {
    closeSync(fd);
  }
}

/** Every top-level session file, newest first. */
export function listSessions(env = process.env) {
  const root = projectsDir(env);
  if (!existsSync(root)) return [];
  const out = [];
  for (const folder of safeReaddir(root)) {
    const dir = join(root, folder);
    for (const file of safeReaddir(dir)) {
      if (!file.endsWith('.jsonl')) continue;
      const path = join(dir, file);
      try {
        const st = statSync(path);
        if (st.isFile()) out.push({ id: file.slice(0, -6), folder, path, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // Gone or unreadable: skip it.
      }
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

const SKIP_PROMPT = /^<(local-command-|bash-|task-notification|system-reminder|user-memory-input)/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}

/** What the person typed, or null for tool results, reminders and Claude Code's own notes. */
export function promptText(entry) {
  if (!entry || entry.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return null;
  if (entry.toolUseResult !== undefined) return null;
  const content = entry.message?.content;
  if (Array.isArray(content) && content.some((p) => p?.type === 'tool_result')) return null;
  let text = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  const command = text.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
    text = `${command[1].trim()} ${args ? args[1].trim() : ''}`.trim();
  }
  if (!text || SKIP_PROMPT.test(text)) return null;
  return text;
}

/** Build a session from parsed transcript entries (pure). */
export function sessionFromEntries(entries, meta = {}) {
  const turns = [];
  let title = null;
  let summary = null;
  let cwd = null;
  let branch = null;
  let started = null;
  let updated = null;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') title = entry.customTitle;
    if (entry.type === 'summary' && typeof entry.summary === 'string') summary = entry.summary;
    if (entry.type !== 'user' && entry.type !== 'assistant') continue;
    if (!cwd && typeof entry.cwd === 'string') cwd = entry.cwd;
    if (typeof entry.gitBranch === 'string' && entry.gitBranch) branch = entry.gitBranch;
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at)) {
      if (started === null) started = at;
      updated = at;
    }
    const prompt = promptText(entry);
    if (prompt !== null) {
      turns.push({ n: turns.length + 1, prompt, at: Number.isFinite(at) ? at : null, reply: '', model: null, tools: {} });
      continue;
    }
    if (entry.type !== 'assistant' || entry.isSidechain || turns.length === 0) continue;
    const turn = turns.at(-1);
    const content = entry.message?.content;
    if (typeof entry.message?.model === 'string' && !entry.message.model.startsWith('<')) turn.model = entry.message.model;
    const text = textOf(content).trim();
    if (text) turn.reply = turn.reply ? `${turn.reply}\n\n${text}` : text;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'tool_use' && typeof part.name === 'string') turn.tools[part.name] = (turn.tools[part.name] ?? 0) + 1;
      }
    }
  }
  const firstPrompt = turns[0]?.prompt ?? '';
  return {
    id: meta.id ?? null,
    path: meta.path ?? null,
    cwd,
    project: cwd ? basename(cwd) : meta.folder ?? null,
    branch,
    title: oneLine(title || summary || firstPrompt || 'Untitled chat', 70),
    started,
    updated,
    turns,
  };
}

const KEEP_TYPES = ['"type":"user"', '"type":"assistant"', '"type":"custom-title"', '"type":"summary"'];

/** Read one session file. */
export function readSession(file) {
  const entries = [];
  forEachLine(file.path, (line) => {
    if (!line.startsWith('{') || line.startsWith('{"type":"api-request')) return;
    if (!KEEP_TYPES.some((t) => line.includes(t))) return;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // A half-written last line: skip it.
    }
  });
  return sessionFromEntries(entries, file);
}

/**
 * Find a session: "latest" (default) is the newest in this folder, else the newest anywhere;
 * otherwise an id or id prefix (4+ characters), or words from the title.
 * @returns {{ file: object, note?: string } | null}
 */
export function pickSession(files, query, cwd) {
  if (files.length === 0) return null;
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q || q === 'latest' || q === 'last') {
    const here = files.filter((f) => f.folder === projectFolderName(cwd));
    if (here.length > 0) return { file: here[0] };
    return { file: files[0], note: 'No chat from this folder; using your newest chat.' };
  }
  const byId = files.filter((f) => f.id === q || (q.length >= 4 && f.id.startsWith(q)));
  if (byId.length >= 1) return { file: byId[0] };
  const words = q.toLowerCase().split(/\s+/);
  for (const file of files.slice(0, 200)) {
    const session = readSession(file);
    const hay = `${session.title} ${session.turns[0]?.prompt ?? ''}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) return { file, session };
  }
  return null;
}

/** "3-5", "2,4,7", "1-3,9" → a Set of turn numbers, or null for all. */
export function parseTurns(spec) {
  if (typeof spec !== 'string' || !spec.trim()) return null;
  const picked = new Set();
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw new Error(`Turns look like 3-5 or 2,4,7 (got "${spec}")`);
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let n = Math.min(from, to); n <= Math.max(from, to); n += 1) picked.add(n);
  }
  return picked;
}

export function selectTurns(session, turnSet) {
  return turnSet ? session.turns.filter((t) => turnSet.has(t.n)) : session.turns;
}

function toolsLine(tools) {
  const names = Object.entries(tools ?? {});
  if (names.length === 0) return '';
  return `_Tools used: ${names.map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ')}_`;
}

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown');

export function toMarkdown(session, turns = session.turns) {
  const lines = [`# ${session.title}`, ''];
  if (session.cwd) lines.push(`- Folder: ${session.cwd}${session.branch ? ` (${session.branch})` : ''}`);
  lines.push(`- Session: ${session.id}`, `- Started: ${iso(session.started)}`, `- Exported by ClaudeKit for the terminal`, '');
  for (const turn of turns) {
    lines.push(`## ${turn.n}. You`, '', turn.prompt, '');
    lines.push(`## ${turn.n}. Claude${turn.model ? ` (${turn.model})` : ''}`, '', turn.reply || '_(no text reply)_');
    const tools = toolsLine(turn.tools);
    if (tools) lines.push('', tools);
    lines.push('');
  }
  return lines.join('\n');
}

export function toText(session, turns = session.turns) {
  const lines = [session.title, ''];
  for (const turn of turns) {
    lines.push(`You (${turn.n}):`, turn.prompt, '', 'Claude:', turn.reply || '(no text reply)', '');
  }
  return lines.join('\n');
}

export function toJson(session, turns = session.turns) {
  return `${JSON.stringify(
    {
      title: session.title,
      session: session.id,
      folder: session.cwd,
      branch: session.branch,
      started: Number.isFinite(session.started) ? new Date(session.started).toISOString() : null,
      updated: Number.isFinite(session.updated) ? new Date(session.updated).toISOString() : null,
      turns: turns.map((t) => ({ n: t.n, at: Number.isFinite(t.at) ? new Date(t.at).toISOString() : null, prompt: t.prompt, reply: t.reply, model: t.model, tools: t.tools })),
    },
    null,
    2,
  )}\n`;
}

/** The same wrapper the extension uses for reference chats. */
export function toReference(session, turns = session.turns) {
  return [`Use this reference chat as context: ${session.title}`, '', '<reference_chat>', toMarkdown(session, turns), '</reference_chat>', ''].join('\n');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Search every chat for all the words. Returns sessions with matching turns, newest first.
 * @returns {{ session: object, hits: { turn: object, where: 'prompt'|'reply', snippet: string, index: number }[] }[]}
 */
export function searchSessions(files, query, { limit = 20 } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const first = new RegExp(escapeRegExp(words[0]), 'i');
  const results = [];
  for (const file of files) {
    let found = false;
    forEachLine(file.path, (line) => {
      if (first.test(line) && (line.includes('"type":"user"') || line.includes('"type":"assistant"'))) {
        found = true;
        return false;
      }
      return undefined;
    });
    if (!found) continue;
    const session = readSession(file);
    const hits = [];
    for (const turn of session.turns) {
      for (const where of ['prompt', 'reply']) {
        const text = turn[where];
        const lower = text.toLowerCase();
        if (!words.every((w) => lower.includes(w))) continue;
        const index = lower.indexOf(words[0]);
        hits.push({ turn, where, index, snippet: snippetAround(text, index, words[0].length) });
      }
    }
    if (hits.length > 0) results.push({ session, hits });
    if (results.length >= limit) break;
  }
  return results;
}

export function snippetAround(text, index, length, radius = 60) {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return `${start > 0 ? '…' : ''}${oneLine(text.slice(start, end), radius * 2 + length + 2)}${end < text.length ? '…' : ''}`;
}

// ---------------------------------------------------------------- 0.5.0: where your week went

/** Where Claude Code ran, from a chat file's "entrypoint": a person (a terminal, an editor, the app) or `claude -p`. */
export function entrypointKind(entrypoint) {
  if (typeof entrypoint !== 'string' || entrypoint === '') return null;
  if (entrypoint === 'sdk-cli') return 'claudeP';
  // Other scripts (the Agent SDK) and GitHub Actions are neither.
  if (entrypoint.startsWith('sdk-') || entrypoint === 'claude-code-github-action') return null;
  return 'interactive';
}

const firstMatch = (line, re) => {
  const m = line.match(re);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return null;
  }
};

/**
 * One pass over a chat file for `where`: its title (custom title, summary, or the first prompt cut to
 * about 40 characters), folder, last git branch, and the tokens of its answers since `since` by kind
 * (input, output and cache tokens; each answer counted once, though Claude Code writes it once per part).
 * With `tokens: false` the answers aren't read (much faster on big files).
 * @returns {{ title: string|null, cwd: string|null, branch: string|null, tokens: { interactive: number, claudeP: number } }}
 */
export function chatSummary(file, since, { tokens: countTokens = true } = {}) {
  let custom = null;
  let summary = null;
  let first = null;
  let cwd = null;
  let branch = null;
  const tokens = { interactive: 0, claudeP: 0 };
  const seen = new Set();
  forEachLine(file.path, (line) => {
    if (!line.startsWith('{')) return;
    if (line.includes('"type":"custom-title"') || line.includes('"type":"summary"')) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') custom = entry.customTitle;
        if (entry.type === 'summary' && typeof entry.summary === 'string') summary = entry.summary;
      } catch {
        // A half-written line.
      }
      return;
    }
    const isUser = line.includes('"type":"user"');
    const isAssistant = line.includes('"type":"assistant"');
    if (!isUser && !isAssistant) return;
    if (cwd === null) cwd = firstMatch(line, /"cwd":"((?:[^"\\]|\\.)*)"/);
    const b = firstMatch(line, /"gitBranch":"((?:[^"\\]|\\.)*)"/);
    if (b) branch = b;
    if (isUser && first === null) {
      try {
        first = promptText(JSON.parse(line));
      } catch {
        // Skip it.
      }
      return;
    }
    if (!countTokens || !isAssistant || !line.includes('"usage"')) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    const at = Date.parse(entry.timestamp ?? '');
    if (!(at >= since)) return;
    const kind = entrypointKind(entry.entrypoint);
    const usage = entry.message?.usage;
    if (!kind || !usage) return;
    const key = `${entry.message?.id ?? ''}:${entry.requestId ?? ''}`;
    if (key !== ':' && seen.has(key)) return;
    seen.add(key);
    const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    tokens[kind] += n(usage.input_tokens) + n(usage.output_tokens) + n(usage.cache_creation_input_tokens) + n(usage.cache_read_input_tokens);
  });
  const title = custom || summary || (first ? oneLine(first, 40) : null);
  return { title: title ? oneLine(title, 60) : null, cwd, branch, tokens };
}
