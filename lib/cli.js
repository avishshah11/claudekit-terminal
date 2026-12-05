// Every claudekit-terminal command. `run(argv, io)` returns an exit code; all I/O goes through
// `io` so tests can run commands against a temp folder.

import { spawn as nodeSpawn, execFile, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { DOCS, HELP, VERSION } from './docs.js';
import { bar, formatDuration, formatShare, makeFormatters, oneLine } from './format.js';
import {
  chatWeekCost,
  currentPromptCost,
  daysWithoutLimit,
  familyLabel,
  forecast,
  modelCosts,
  repliesLeft,
  weekRecap,
} from './insights.js';
import { briefsDir, defaultBackupDir, pinsDir, projectFolderName, referencesDir, skillsDir } from './paths.js';
import { addSessionEndHook, hasOurHook, isOurCommand, removeOurHooks } from './settings.js';
import { PACKAGE, installSkills, readInstalled, readSettings, remove, removeSkills, selfCommand, setup, writeInstalled, writeSettings } from './setup.js';
import { appCommand, checkForUpdate, installApp, runningFromApp } from './update.js';
import { armAlert, backTime, clearAlert, fireMissedAlert, readAlert, waitForAlert } from './alert.js';
import { PACK_IDS, myPromptSkill, packList, packSkills, skillBody, skillDescription, skillName } from './skills.js';
import { historyEnabled, latestReading, loadState, recordReading } from './state.js';
import { FALLBACK, colorEnabled, formatStatusLine, parseInput } from './statusline.js';
import { countWords, estimateTokens } from './tokens.js';
import { checkKey, forgetKey, saveKey } from './license.js';
import { fetchKeyFor, fetchOffer, gateLines, offerLine, proStatus, redeemTeamCode, refreshKeyIfDue, teamCode } from './pro.js';
import { SITE_NOTICE, TELEMETRY_NOTICE, apiBase, clearQueue, flagNames, flush, flushDue, statusSignals, telemetryAllowed, track } from './telemetry.js';
import { GRANDFATHER_UNTIL, loadTerminal, saveTerminal } from './terminal-state.js';
import { expiringChats, expiryLine } from './cleanup.js';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  listSessions,
  parseTurns,
  pickSession,
  readSession,
  searchSessions,
  selectTurns,
  toJson,
  toMarkdown,
  toReference,
  toText,
} from './transcripts.js';
import { slugify } from './paths.js';

const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/** Split argv into positional words and --flags (with values where the flag takes one). */
export function parseArgs(argv, valued = []) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split('=', 2);
      if (inline !== undefined) flags[name] = inline;
      else if (valued.includes(name) && i + 1 < argv.length) flags[name] = argv[(i += 1)];
      else flags[name] = true;
    } else if (arg === '-h') flags.help = true;
    else words.push(arg);
  }
  return { words, flags };
}

export function defaultIo() {
  return {
    env: process.env,
    cwd: process.cwd(),
    now: () => Date.now(),
    out: (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
    err: (text) => process.stderr.write(text.endsWith('\n') ? text : `${text}\n`),
    color: process.stdout.isTTY === true && colorEnabled(process.argv.slice(2), process.env),
    stdinIsTTY: process.stdin.isTTY === true,
    readStdin: () => readAllStdin(),
    spawn: (cmd, args, opts) => nodeSpawn(cmd, args, { stdio: 'inherit', ...opts }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    notify: (title, message) => desktopNotify(title, message),
    // From the status line: no terminal bell, which would land in the line itself.
    quietNotify: (title, message) => desktopNotify(title, message, { bell: false }),
    // A yes/no question at a terminal (setup); null when nobody can answer.
    ask: process.stdin.isTTY ? (question) => askLine(question) : null,
    self: selfCommand(),
    formatters: makeFormatters(),
    fetch: globalThis.fetch,
    openUrl: (url) => openInBrowser(url),
    // An armed "Claude is back" alert waits in its own detached process (0.3.4).
    startWaiter: () => {
      try {
        nodeSpawn(process.execPath, [fileURLToPath(new URL('../bin/claudekit-terminal.js', import.meta.url)), '__wait'], { detached: true, stdio: 'ignore' }).unref();
      } catch {
        // The status line fires it later if no waiter runs.
      }
    },
    // The status line's once-a-day counts are sent by a detached copy, so it never waits on the network.
    flushInBackground: () => {
      try {
        nodeSpawn(process.execPath, [fileURLToPath(new URL('../bin/claudekit-terminal.js', import.meta.url)), '__flush'], { detached: true, stdio: 'ignore' }).unref();
      } catch {
        // Next time.
      }
    },
  };
}

function openInBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    nodeSpawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

function readAllStdin() {
  return new Promise((resolveText) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolveText(chunks.join('')));
    process.stdin.on('error', () => resolveText(chunks.join('')));
  });
}

function askLine(question) {
  return new Promise((resolveAnswer) => {
    process.stdout.write(question);
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    process.stdin.once('data', (chunk) => {
      process.stdin.pause();
      resolveAnswer(String(chunk).trim());
    });
  });
}

function desktopNotify(title, message, { bell = true } = {}) {
  const done = () => {};
  if (process.platform === 'darwin') {
    execFile('osascript', ['-e', `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}`], done);
  } else if (process.platform === 'linux') {
    execFile('notify-send', [title, message], done);
  } else if (process.platform === 'win32') {
    // 0.3.4: a Windows toast through PowerShell, as Windows PowerShell's own app id.
    const text = (value) => String(value).replace(/'/g, "''");
    const script = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
      '$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
      '$x = $t.GetElementsByTagName("text")',
      `$x.Item(0).AppendChild($t.CreateTextNode('${text(title)}')) > $null`,
      `$x.Item(1).AppendChild($t.CreateTextNode('${text(message)}')) > $null`,
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($t))",
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, done);
  }
  if (bell) process.stdout.write('\x07');
}

const COMMANDS = {
  statusline: statusLineCommand,
  setup: setupCommand,
  remove: removeCommand,
  uninstall: removeCommand,
  usage: usageCommand,
  week: weekCommand,
  notify: notifyCommand,
  search: searchCommand,
  recall: recallCommand,
  map: mapCommand,
  export: exportCommand,
  backup: backupCommand,
  fork: forkCommand,
  reference: referenceCommand,
  brief: briefCommand,
  pins: pinsCommand,
  pin: pinCommand,
  prompts: promptsCommand,
  tokens: tokensCommand,
  activate: activateCommand,
  pro: proCommand,
  license: licenseCommand,
  telemetry: telemetryCommand,
  __flush: async (_args, io) => {
    await flush(io.env, loadTerminal(io.env, io.now()), VERSION, io.fetch, 4000);
    await checkForUpdate({ env: io.env, version: VERSION, fetch: io.fetch, spawn: io.spawn, now: io.now() });
    return 0;
  },
  // The background waiter for an armed "Claude is back" alert (0.3.4).
  __wait: (_args, io) => waitForAlert({ env: io.env, now: io.now, sleep: io.sleep, notify: io.notify }).then(() => 0, () => 0),
  // Started by the daily update check through npx: this newer version refreshes setup's own copy
  // and its /ck- commands, quietly. Only when setup made that copy.
  __refresh: (_args, io) => refreshApp(io),
  docs: (_args, io) => (io.out(DOCS(io.self.say)), 0),
  help: (_args, io) => (io.out(HELP(io.self.say)), 0),
  version: (_args, io) => (io.out(VERSION), 0),
};

export async function run(argv, io = defaultIo()) {
  const [first, ...rest] = argv;
  if (first === '--version' || first === '-v') return COMMANDS.version([], io);
  if (first === '--help' || first === '-h') return COMMANDS.help([], io);
  if (!first || first.startsWith('--')) {
    // Claude Code pipes JSON in; a person typing the bare command gets the help. 0.3.5: until
    // ClaudeKit is set up, the bare command (what people type after seeing the package name)
    // offers setup first; it used to print the help and stop, and almost nobody went on to setup.
    if (io.stdinIsTTY) {
      if (!first && io.ask && !isOurCommand(readSettings(io.env).settings.statusLine?.command)) {
        const answer = await io.ask('Set up ClaudeKit in Claude Code now? Your limits and reset times show under every prompt; "remove" undoes it. [Y/n] ');
        if (!/^n/i.test((answer ?? '').trim())) return run(['setup'], io);
      }
      return COMMANDS.help([], io);
    }
    return statusLineCommand(argv, io);
  }
  const command = COMMANDS[first];
  if (!command) {
    io.err(`Unknown command "${first}". Run "${io.self.say} help" for the list.`);
    return 2;
  }
  if (first === '__flush' || first === '__refresh' || first === '__wait' || first === 'version') return command(rest, io);
  const state = loadTerminal(io.env, io.now());
  io.state = state;
  showNotices(io, state, first);
  const started = Date.now();
  let code;
  try {
    code = await command(rest, io);
  } catch (error) {
    io.err(error?.message ?? String(error));
    code = 1;
  }
  if (!io.skipTracking) {
    track(io.env, io.state, 'command', first, io.now(), { c: Number.isInteger(code) ? code : 1, ms: Math.max(0, Date.now() - started), f: flagNames(rest) });
    if (first === 'setup' && code !== 0) track(io.env, io.state, 'setup_step', 'failed', io.now());
    // About once an hour, from a normal command; at once for the steps that matter most to the funnel.
    if (['setup', 'pro', 'activate'].includes(first) || flushDue(io.env, io.state, io.now())) {
      // An attempt counts even if it fails, so an offline terminal doesn't wait on every command.
      await flush(io.env, io.state, VERSION, io.fetch, 1500);
      io.state.lastFlush = new Date(io.now()).toISOString();
      saveTerminal(io.state, io.env);
    }
  }
  return code;
}

/** The one-time notices: what is counted (and how to stop it), and the Jan 31 carve-out for existing users. */
function showNotices(io, state, command) {
  let changed = false;
  if (!state.noticeShown.grandfather && state.grandfatherUntil && Date.parse(state.grandfatherUntil) > io.now()) {
    io.err(`Heads-up: ClaudeKit Pro features in the terminal (the early run-out forecast and replies left, notify, search and export beyond 7 days, backup, fork, reference) are part of ClaudeKit Pro from 0.3.0. They stay free for you until Jan 31, 2027. After that they're in ClaudeKit Pro, one licence with the browser extension: ${io.self.say} pro`);
    state.noticeShown.grandfather = true;
    changed = true;
    track(io.env, state, 'notice', 'grandfather', io.now());
  }
  if (!state.noticeShown.telemetry && command !== 'telemetry') {
    io.err(TELEMETRY_NOTICE(io.self.say));
    state.noticeShown.telemetry = true;
    state.noticeShown.site = true;
    changed = true;
    track(io.env, state, 'notice', 'telemetry', io.now());
  } else if (state.noticeShown.telemetry && !state.noticeShown.site && command !== 'telemetry') {
    // Seen before 0.3.1: say once that setups may appear on the site (nothing to say if counts are off).
    if (state.telemetry !== false) io.err(SITE_NOTICE(io.self.say));
    state.noticeShown.site = true;
    changed = true;
    track(io.env, state, 'notice', 'site', io.now());
  }
  if (changed) saveTerminal(state, io.env);
}

/** This terminal's Pro status; a key that has ended or ends within 5 days is refreshed first. */
async function currentPro(io, state) {
  const status = proStatus(io.env, state, io.now());
  if (status.key === 'expired' || (status.via === 'key' && Date.parse(status.exp) - io.now() < 5 * 86_400_000)) {
    if (await refreshKeyIfDue(io.env, io.fetch, io.now())) return proStatus(io.env, state, io.now());
  }
  return status;
}

/** Pro, or the reason it isn't, printed. Counts the gate hit. A key near its end is refreshed first. */
async function requirePro(io, feature, { silent = false } = {}) {
  const state = io.state ?? loadTerminal(io.env, io.now());
  const status = await currentPro(io, state);
  if (status.pro) return true;
  track(io.env, state, 'pro_gate', feature, io.now());
  if (status.key === 'expired') track(io.env, state, 'key_expired', status.trial ? 'trial' : 'paid', io.now());
  if (!silent) io.out(gateLines(feature, io.self.say, status).join('\n'));
  return false;
}

// Free shows the run-out time once a limit is 70% used,
// like the extension's free forecast; Pro shows it from 20%, plus replies left. Free search and
// export cover the last 7 days; Pro covers all time.
export const FREE_FORECAST_FROM = 70;
export const FREE_HISTORY_DAYS = 7;
const FREE_HISTORY_MS = FREE_HISTORY_DAYS * 86_400_000;

/** The run-out forecast for one limit, if this terminal may show it at this level. */
function forecastFor(readings, cur, key, pro) {
  if (!pro && !(cur?.[key] >= FREE_FORECAST_FROM)) return null;
  return forecast(readings, cur, key);
}

/** Pro, for a command with free and Pro parts. Nothing is printed or counted. */
async function hasPro(io) {
  return (await currentPro(io, io.state ?? loadTerminal(io.env, io.now()))).pro;
}

// ---------------------------------------------------------------- status line

async function statusLineCommand(argv, io) {
  const raw = io.stdinIsTTY ? '' : await io.readStdin();
  io.out(statusLineFor(raw, argv, io));
  return 0;
}

/** Never throws: the status line must always print something. */
export function statusLineFor(raw, argv, io) {
  const ours = ownStatusLine(raw, argv, io);
  if (!argv.includes('--chain')) return ours;
  // 0.3.4: someone's own status line, kept: theirs first, ClaudeKit's on the row below.
  const theirs = chainedLine(raw, io);
  return theirs ? `${theirs}\n${ours}` : ours;
}

function chainedLine(raw, io) {
  try {
    const command = readInstalled(io.env).chain;
    if (typeof command !== 'string' || !command.trim()) return '';
    const out = (io.runStatusCommand ?? runStatusCommand)(command, raw);
    return String(out ?? '').replace(/\s+$/, '');
  } catch {
    return '';
  }
}

function runStatusCommand(command, input) {
  return execSync(command, { input, encoding: 'utf8', timeout: 1500, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
}

function ownStatusLine(raw, argv, io) {
  const color = colorEnabled(argv, io.env);
  const data = parseInput(raw);
  if (!data) return FALLBACK;
  const now = io.now();
  let terminal = null;
  let pro = false;
  try {
    terminal = loadTerminal(io.env, now);
    pro = proStatus(io.env, terminal, now).pro;
  } catch {
    terminal = null;
  }
  let insights = null;
  if (historyEnabled(argv, io.env)) {
    try {
      const { state, reading } = recordReading(data, now, io.env);
      insights = {
        promptCost: currentPromptCost(state.readings, reading),
        // Free shows the run-out time from 70% used; Pro from 20%, plus replies left.
        forecast: forecastFor(state.readings, reading, 'h', pro),
        repliesLeft: pro ? repliesLeft(state.readings, reading) : null,
      };
    } catch {
      insights = null;
    }
  }
  if (terminal) dailyStatusCount(io, terminal, data, now);
  // An armed "Claude is back" alert that's due with no waiter left (say, after a restart).
  try {
    fireMissedAlert(io.env, { now, notify: io.quietNotify ?? io.notify });
  } catch {
    // Never in the way of the line.
  }
  let handoffHint = false;
  try {
    handoffHint = existsSync(join(skillsDir(io.env), 'ck-handoff', 'SKILL.md'));
  } catch {
    handoffHint = false;
  }
  return formatStatusLine(data, {
    now,
    color,
    insights,
    handoffHint,
    notice: terminal ? [statusNotice(terminal, now), expirySegment(io, terminal, now)].filter(Boolean).join(' │ ') || null : null,
    formatTime: io.formatters.formatTime,
    formatWeekday: io.formatters.formatWeekday,
  });
}

/** Existing users are told on the line itself: the day after they get 0.3.0, and Jan 25–31. */
function statusNotice(terminal, now) {
  if (!terminal.grandfatherUntil) return null;
  const until = Date.parse(terminal.grandfatherUntil);
  if (!(until > now)) return null;
  const created = Date.parse(terminal.created);
  if (Number.isFinite(created) && now - created < 86_400_000) return 'ClaudeKit Pro free for you until Jan 31';
  if (until - now < 7 * 86_400_000) return 'Pro features end Jan 31: claudekit-terminal pro';
  return null;
}

/**
 * "Claude Code deletes 3 chats ≤3d" when chats are about to go. Once a day at most:
 * the note stays for its first hour that day. The files are checked at most once an hour.
 */
function expirySegment(io, terminal, now) {
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    const shown = terminal.expiryNote;
    if (shown?.day === day && now - Date.parse(shown.from) >= 3_600_000) return null;
    const cached = terminal.expiring;
    let count = cached && now - Date.parse(cached.at) < 3_600_000 ? cached.count : null;
    if (count === null) {
      count = expiringChats(io.env, now).count;
      terminal.expiring = { at: new Date(now).toISOString(), count };
      saveTerminal(terminal, io.env);
    }
    if (!(count > 0)) return null;
    if (shown?.day !== day) {
      terminal.expiryNote = { day, from: new Date(now).toISOString() };
      terminal.expiryWarnedAt = new Date(now).toISOString();
      saveTerminal(terminal, io.env);
    }
    return `Claude Code deletes ${count} ${count === 1 ? 'chat' : 'chats'} ≤3d`;
  } catch {
    return null;
  }
}

/**
 * Once a day: when counts are on, "the status line ran" plus plan, limit-hit and usage-band words;
 * and, for setup's own copy, the update check (0.3.3). Both happen in a detached background job.
 */
function dailyStatusCount(io, terminal, data, now) {
  try {
    const day = new Date(now).toISOString().slice(0, 10);
    if (terminal.lastDaily === day) return;
    const counts = telemetryAllowed(io.env, terminal);
    const update = !io.env.CLAUDEKIT_NO_UPDATE && runningFromApp(io.env);
    if (!counts && !update) return;
    terminal.lastDaily = day;
    saveTerminal(terminal, io.env);
    if (counts) {
      track(io.env, terminal, 'command', 'statusline', now);
      for (const signal of statusSignals(data)) track(io.env, terminal, 'signal', signal, now);
    }
    io.flushInBackground?.();
  } catch {
    // Never in the way of the line.
  }
}

// ---------------------------------------------------------------- setup / remove

const SAMPLE_LINE = 'Opus 5.5 · ctx 45% │ 5h 62% +3% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM · ~13%/day';

/**
 * 0.3.4: what setup can show at once, from the chats already on this computer: how many, how
 * recent (the last 7 days by day), and any Claude Code is about to delete. Empty with no chats.
 */
function firstReport(io, say) {
  try {
    const files = listSessions(io.env);
    if (files.length === 0) return [];
    const now = io.now();
    const f = io.formatters;
    const projects = new Set(files.map((file) => file.folder)).size;
    const days = Array.from({ length: 7 }, (_, i) => {
      const start = new Date(now - (6 - i) * 86_400_000);
      start.setHours(0, 0, 0, 0);
      return { start: start.getTime(), label: f.formatWeekday(start), n: 0 };
    });
    for (const file of files) {
      for (let i = days.length - 1; i >= 0; i -= 1) {
        if (file.mtimeMs >= days[i].start) {
          if (file.mtimeMs <= now) days[i].n += 1;
          break;
        }
      }
    }
    const week = days.reduce((sum, d) => sum + d.n, 0);
    const lines = [
      `On this computer: ${files.length} Claude Code ${files.length === 1 ? 'chat' : 'chats'} in ${projects} ${projects === 1 ? 'project' : 'projects'}, ${week} used in the last 7 days.`,
      `  Last 7 days: ${days.map((d) => `${d.label} ${d.n}`).join(' · ')}`,
    ];
    const expiring = expiryLine(expiringChats(io.env, now), say);
    if (expiring) lines.push(`  ${expiring}`);
    lines.push('');
    return lines;
  } catch {
    return [];
  }
}

/** `__refresh`: this (newer) version replaces setup's own copy and rewrites the /ck- commands it added. */
function refreshApp(io) {
  try {
    const installed = readInstalled(io.env);
    if (!installed.app) return 0;
    (io.installApp ?? installApp)(io.env);
    const packs = [...new Set(Object.values(installed.skills).map((skill) => skill.pack))].filter((id) => PACK_IDS.includes(id));
    setup(io.env, { run: appCommand(io.env), say: installed.say || `npx ${PACKAGE}`, packs, app: true });
  } catch {
    // The old copy keeps working; tomorrow's check tries again.
  }
  return 0;
}

async function setupCommand(argv, io) {
  const { flags } = parseArgs(argv, ['packs', 'command']);
  const packs = flags['no-packs'] ? [] : typeof flags.packs === 'string' ? flags.packs.split(',').map((s) => s.trim()).filter(Boolean) : ['developers'];
  for (const id of packs) if (!PACK_IDS.includes(id)) throw new Error(`No pack called "${id}". Packs: ${PACK_IDS.join(', ')}`);
  // Through npx (0.3.3): its own copy in ~/.claudekit/app, so the status line starts fast with no
  // global install, and keeps itself up to date.
  const useApp = typeof flags.command !== 'string' && (io.self.run.startsWith('npx') || runningFromApp(io.env));
  if (useApp) (io.installApp ?? installApp)(io.env);
  const self = typeof flags.command === 'string'
    ? { run: flags.command, say: flags.command }
    : useApp ? { run: appCommand(io.env), say: io.self.say } : io.self;
  // 0.3.4: someone with their own status line is asked to keep it and get ClaudeKit's below it,
  // instead of needing --force (--chain says yes without asking).
  let chain = flags.chain === true;
  if (!chain && flags.force !== true) {
    const existing = readSettings(io.env).settings.statusLine;
    if (existing && typeof existing === 'object' && !isOurCommand(existing.command) && io.ask) {
      const answer = await io.ask(`You already have a status line (${oneLine(existing.command ?? '', 50)}). Keep yours and add ClaudeKit's below it? [Y/n] `);
      chain = !/^n/i.test(answer ?? '');
    }
  }
  const status = proStatus(io.env, io.state ?? loadTerminal(io.env, io.now()), io.now());
  // 0.3.4: Pro (backup is Pro) is asked once whether to back up after every session, so Claude
  // Code's 30-day cleanup can't delete chats; --auto-backup says yes without asking.
  let autoBackupOn = flags['auto-backup'] === true;
  if (!autoBackupOn && status.pro && io.ask && !hasOurHook(readSettings(io.env).settings)) {
    const answer = await io.ask('Back up your chats after every session, so Claude Code\'s cleanup can\'t delete them (~/claudekit-backup)? [Y/n] ');
    autoBackupOn = !/^n/i.test(answer ?? '');
  }
  const result = setup(io.env, {
    run: self.run, say: self.say, force: flags.force === true, packs, autoBackup: autoBackupOn, app: useApp, chain,
    alert: flags['no-alert'] !== true,
  });
  const lines = ['ClaudeKit for the terminal is set up.', ''];
  if (result.statusLine.kept) {
    lines.push(`  • Status line: you already have one (${oneLine(result.statusLine.kept.command ?? '', 60)}), so it was kept.`);
    lines.push(`    To show ClaudeKit's below yours: ${self.say} setup --chain. To replace yours: --force (remove puts it back).`);
  } else if (result.statusLine.chained) {
    lines.push('  ✓ Status line in Claude Code, below yours (yours stays as it is; remove puts it back alone)');
  } else {
    lines.push(`  ✓ Status line in Claude Code${useApp ? '' : `: ${result.statusLine.command}`}`);
    if (result.replaced) lines.push(`    Replaced your old status line; "${self.say} remove" puts it back.`);
  }
  if (result.backupSaved) lines.push(`    Your old settings are saved as ${result.settingsPath}.claudekit-backup`);
  const core = result.written.filter((n) => ['ck-handoff', 'ck-optimize', 'ck-pin', 'ck-recall'].includes(n));
  lines.push(`  ✓ ${result.written.length} commands in Claude Code: ${core.map((n) => `/${n}`).join(', ')}, plus ${result.written.length - core.length} prompts (type /ck- to see them)`);
  if (result.skipped.length > 0) lines.push(`    Kept ${result.skipped.length} of your own: ${result.skipped.map((n) => `/${n}`).join(', ')}`);
  if (result.alert) {
    lines.push(status.pro
      ? '  ✓ "Claude is back" alert when a limit stops Claude, even with the terminal closed'
      : `  • "Claude is back" alert when a limit stops Claude: ClaudeKit Pro (${self.say} pro)`);
  }
  if (useApp) lines.push('  ✓ Updates itself once a day (off: CLAUDEKIT_NO_UPDATE=1)');
  lines.push(`  ${result.autoBackup ? '✓ Backs up your chats after every session' : `• Chat backup after every session is off (turn on: ${self.say} backup --auto)`}`);
  lines.push('');
  lines.push(...firstReport(io, self.say));
  lines.push('Open Claude Code. After its first reply your limits show at the bottom, like this:');
  lines.push(`  ${SAMPLE_LINE}`);
  lines.push('');
  lines.push(`Everything it does: ${self.say} docs   ·   Undo: ${self.say} remove`);
  lines.push(status.via === 'key'
    ? `ClaudeKit Pro is on until ${new Date(status.exp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.`
    : status.via === 'grandfather'
      ? 'Pro features stay free for you until Jan 31, 2027.'
      : `Free: the status line, usage, week, the last 7 days of search and export, prompts, tokens, pins. Pro (early forecast, replies left, notify, all-time search, backup, fork): ${self.say} pro`);
  io.out(lines.join('\n'));
  if (io.state) {
    if (!result.statusLine.kept) track(io.env, io.state, 'setup_step', 'settings', io.now());
    if (result.written.length) track(io.env, io.state, 'setup_step', 'commands', io.now());
    if (result.autoBackup) track(io.env, io.state, 'setup_step', 'hook', io.now());
    if (result.statusLine.chained) track(io.env, io.state, 'setup_step', 'chain', io.now());
    if (result.alert) track(io.env, io.state, 'setup_step', 'alert', io.now());
    track(io.env, io.state, 'setup', result.statusLine.kept ? 'kept_statusline' : 'done', io.now());
  }
  return 0;
}

function removeCommand(argv, io) {
  const { flags } = parseArgs(argv);
  // --all deletes ~/.claudekit, this terminal's id and queued counts with it: nothing more is sent.
  if (flags.all) io.skipTracking = true;
  const result = remove(io.env, { all: flags.all === true });
  const lines = ['ClaudeKit for the terminal is removed.'];
  if (result.settingsError) lines.push(`  • Settings not changed: ${result.settingsError}`);
  else lines.push(result.settingsChanged ? `  ✓ Status line${result.restored ? ' put back to yours' : ' removed'}, ClaudeKit's hooks (backup, "Claude is back") off` : '  • Nothing of ClaudeKit in your Claude Code settings');
  lines.push(`  ✓ ${result.removed.length} /ck- commands removed`);
  lines.push(result.deletedData ? '  ✓ ~/.claudekit deleted (usage numbers, pins, briefs, references)' : '  • Kept ~/.claudekit (usage numbers, pins, briefs). Delete it too: remove --all');
  lines.push(`  • Chat backups, if any, stay in ${defaultBackupDir(io.env)}`);
  io.out(lines.join('\n'));
  if (io.state && !flags.all) track(io.env, io.state, 'remove', 'done', io.now());
  return 0;
}

// ---------------------------------------------------------------- limits

function noUsage(io) {
  io.out(`No usage numbers yet. They come from Claude Code's status line: run "${io.self.say} setup", then send a message in Claude Code (Claude Pro, Max or Ultra plan).`);
  return 0;
}

function usageCommand(_argv, io) {
  const state = loadState(io.env);
  const cur = latestReading(state);
  if (!cur) return noUsage(io);
  const now = io.now();
  const f = io.formatters;
  const b = (t) => (io.color ? `${BOLD}${t}${RESET}` : t);
  const dim = (t) => (io.color ? `${DIM}${t}${RESET}` : t);
  const lines = [`${b('Claude usage')} ${dim(`(as of ${f.formatTime(new Date(cur.t))}, from Claude Code)`)}`, ''];
  const row = (label, used, reset, extra) => {
    const resetText = reset > now ? `resets ${f.formatWeekday(new Date(reset))} ${f.formatTime(new Date(reset))} (in ${formatDuration(reset - now)})` : 'has reset since';
    lines.push(`${label.padEnd(15)}${String(Math.round(used)).padStart(3)}%  ${bar(used)}  ${resetText}`);
    if (extra) lines.push(`${''.padEnd(22)}${extra}`);
  };
  const pro = proStatus(io.env, io.state ?? loadTerminal(io.env, now), now).pro;
  // What Pro would add right now: the run-out time between 20% and 70%, and replies left.
  let withheld = null;
  if (!pro && cur.h !== null && cur.h < 100) {
    const early = cur.h >= 20 && cur.h < FREE_FORECAST_FROM && Number.isFinite(forecast(state.readings, cur, 'h')?.runsOutAt);
    const replies = cur.h >= 50 && Number.isFinite(repliesLeft(state.readings, cur));
    if (early || replies) withheld = early ? 'early' : 'replies';
  }
  if (cur.h !== null) {
    const fc = forecastFor(state.readings, cur, 'h', pro);
    const left = pro ? repliesLeft(state.readings, cur) : null;
    const bits = [];
    if (cur.h >= 100) bits.push('Limit reached');
    else if (fc?.runsOutAt) bits.push(`At this pace: runs out ~${f.formatTime(new Date(fc.runsOutAt))}`);
    else if (fc?.lasts) bits.push('At this pace: lasts until the reset');
    if (Number.isFinite(left) && cur.h < 100) bits.push(`about ${left} ${left === 1 ? 'reply' : 'replies'} left on ${familyLabel(cur.m)}`);
    row('Session (5h)', cur.h, cur.hr, bits.join(' · '));
  }
  if (cur.w !== null) {
    const fc = forecastFor(state.readings, cur, 'w', pro);
    const bits = [];
    if (cur.wr > now && cur.w < 100) {
      const days = (cur.wr - now) / 86_400_000;
      if (days >= 1) bits.push(`about ${formatShare((100 - cur.w) / days)} a day`);
      else if (100 - cur.w >= 25) bits.push('Use it: unused limit does not roll over');
    }
    if (cur.w >= 100) bits.push('Limit reached');
    else if (fc?.runsOutAt) bits.push(`At this pace: runs out ${f.formatWeekday(new Date(fc.runsOutAt))} ${f.formatTime(new Date(fc.runsOutAt))}`);
    row('Week', cur.w, cur.wr, bits.join(' · '));
  }
  lines.push('');
  const last = currentPromptCost(state.readings, cur);
  if (Number.isFinite(last)) lines.push(`Last prompt     about ${formatShare(last)} of your session (${familyLabel(cur.m)})`);
  const chat = chatWeekCost(state.readings, cur);
  if (Number.isFinite(chat)) lines.push(`This chat       about ${formatShare(chat)} of your week`);
  const models = modelCosts(state.readings);
  if (models.length > 0) lines.push(`Per prompt      ${models.map((m) => `${familyLabel(m.m)} ~${formatShare(m.avg)}`).join(' · ')} of a session`);
  const days = daysWithoutLimit(state.hits, now);
  if (days !== null) lines.push(days === 0 ? 'Limit           you are at a limit now' : `No limit hit    for ${days} ${days === 1 ? 'day' : 'days'}`);
  if (lines.at(-1) === '') lines.pop();
  if (withheld && io.state) {
    track(io.env, io.state, 'pro_gate', 'forecast', now);
    if (proHintDue(io, 'usage')) {
      lines.push('', withheld === 'early'
        ? `Pro: when you'll run out from 20% used (free shows it from ${FREE_FORECAST_FROM}%), and replies left. ${io.self.say} pro`
        : `Pro: about how many replies you have left at this pace. ${io.self.say} pro`);
    }
  }
  const warning = expiryWarning(io, now);
  if (warning) lines.push('', warning);
  io.out(lines.join('\n'));
  return 0;
}

/**
 * The free warning before Claude Code deletes chats: at most once a day, in `usage`.
 * Running `backup` without Pro within a day of it counts as pro_gate "backup_warning".
 */
function expiryWarning(io, now) {
  const state = io.state;
  if (!state) return '';
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.hints?.expiry === day) return '';
  const line = expiryLine(expiringChats(io.env, now), io.self.say);
  if (!line) return '';
  state.hints = { ...(state.hints ?? {}), expiry: day };
  state.expiryWarnedAt = new Date(now).toISOString();
  saveTerminal(state, io.env);
  return line;
}

/** At most one "Pro: …" hint per command per day. */
function proHintDue(io, command) {
  const state = io.state;
  if (!state) return false;
  const day = new Date(io.now()).toISOString().slice(0, 10);
  if (state.hints?.[command] === day) return false;
  state.hints = { ...(state.hints ?? {}), [command]: day };
  saveTerminal(state, io.env);
  return true;
}

function weekCommand(_argv, io) {
  const state = loadState(io.env);
  if (state.readings.length === 0) return noUsage(io);
  const now = io.now();
  const f = io.formatters;
  const recap = weekRecap(state.readings, state.hits, now, f.dayKey);
  const from = new Date(now - 6 * 86_400_000);
  const lines = [`Your Claude week (${f.formatDate(from)} – ${f.formatDate(new Date(now))})`, ''];
  if (recap.weekUsed !== null) lines.push(`Weekly limit used   ${Math.round(recap.weekUsed)}%  ${bar(recap.weekUsed)}  resets ${f.formatWeekday(new Date(recap.weekResetsAt))} ${f.formatTime(new Date(recap.weekResetsAt))}`);
  if (recap.busiest) {
    const [y, m, d] = recap.busiest.day.split('-').map(Number);
    lines.push(`Busiest day         ${f.formatWeekday(new Date(y, m - 1, d, 12))} (${formatShare(recap.busiest.used)} of the week)`);
  }
  lines.push(`Days active         ${recap.daysActive} of 7`);
  lines.push(`Prompts measured    ${recap.prompts}`);
  lines.push(`Limit hits          ${recap.limitHits}`);
  const days = daysWithoutLimit(state.hits, now);
  if (days !== null && days > 0) lines.push(`Days without a limit ${days}`);
  if (recap.byDay.length > 1) {
    lines.push('', 'By day:');
    for (const { day, used } of recap.byDay) {
      const [y, m, d] = day.split('-').map(Number);
      lines.push(`  ${f.formatWeekday(new Date(y, m - 1, d, 12)).padEnd(4)} ${bar(Math.min(100, used * 3), 12)} ${formatShare(used)}`);
    }
  }
  io.out(lines.join('\n'));
  return 0;
}

async function notifyCommand(argv, io) {
  const { flags } = parseArgs(argv);
  // 0.3.4: Claude Code's StopFailure hook (setup adds it) calls this with the error on stdin. Quiet:
  // a hook's output goes nowhere useful, and it must never get in Claude Code's way.
  if (flags.hook) return notifyFromHook(io);
  if (flags.cancel) {
    const had = readAlert(io.env);
    clearAlert(io.env);
    io.out(had ? 'Cancelled the "Claude is back" alert.' : 'No "Claude is back" alert was set.');
    return 0;
  }
  if (!(await requirePro(io, 'notify'))) return 4;
  if (flags.test) {
    io.notify('ClaudeKit', 'Test: this is how "Claude is back" looks.');
    io.out('Sent a test notification.');
    return 0;
  }
  const cur = latestReading(loadState(io.env));
  const now = io.now();
  if (!cur) return noUsage(io);
  const back = backTime(cur, now, { strict: true });
  if (!back) {
    const armed = readAlert(io.env);
    if (armed && armed.at > now) {
      io.out(`A "Claude is back" alert is set for ${whenText(io, armed.at, now)}. Cancel it: ${io.self.say} notify --cancel`);
      return 0;
    }
    io.out(`You're not at a limit (5h ${cur.h ?? '?'}%, week ${cur.w ?? '?'}%). When Claude Code stops on a limit, ClaudeKit sets the alert by itself; or run this then.`);
    return 0;
  }
  if (flags.wait) {
    io.out(`Claude is back ${whenText(io, back.at, now)}, when your ${back.names.join(' and ')} resets. Keep this open; you'll get a notification. Ctrl+C stops it.`);
    let wait = back.at - now;
    while (wait > 0) {
      const step = Math.min(wait, 60 * 60 * 1000);
      await io.sleep(step);
      wait -= step;
    }
    io.notify('Claude is back', 'Your Claude limit has reset. Pick up where you left off.');
    io.out('Claude is back.');
    return 0;
  }
  armAlert(io.env, back, { now, startWaiter: io.startWaiter ?? (() => {}) });
  if (io.state) track(io.env, io.state, 'alert', 'armed', now);
  io.out(`Claude is back ${whenText(io, back.at, now)}, when your ${back.names.join(' and ')} resets. You'll get a notification then, even if you close this terminal.\nCancel: ${io.self.say} notify --cancel`);
  return 0;
}

/** "Thu 9:00 AM (in 2h 10m)" */
function whenText(io, at, now) {
  const f = io.formatters;
  return `${f.formatWeekday(new Date(at))} ${f.formatTime(new Date(at))} (in ${formatDuration(at - now)})`;
}

/** The StopFailure hook: on a usage limit, arm the alert (Pro); otherwise nothing. Always exits 0. */
async function notifyFromHook(io) {
  try {
    const data = JSON.parse((await io.readStdin()) || '{}');
    if (data?.error !== 'rate_limit') return 0;
    const now = io.now();
    const state = loadTerminal(io.env, now);
    io.state = state;
    if (!proStatus(io.env, state, now).pro) {
      track(io.env, state, 'pro_gate', 'notify_auto', now);
      return 0;
    }
    const back = backTime(latestReading(loadState(io.env)), now, { limitHit: true });
    if (!back) return 0;
    armAlert(io.env, back, { now, startWaiter: io.startWaiter ?? (() => {}) });
    track(io.env, state, 'alert', 'armed', now);
  } catch {
    // Never in Claude Code's way.
  }
  return 0;
}

// ---------------------------------------------------------------- chats

function needChat(argv, io) {
  const { words, flags } = parseArgs(argv, ['format', 'turns', 'out', 'limit']);
  const files = listSessions(io.env);
  if (files.length === 0) throw new Error("No Claude Code chats found on this computer (they live in ~/.claude/projects).");
  const picked = pickSession(files, words.join(' '), io.cwd);
  if (!picked) throw new Error(`No chat matches "${words.join(' ')}". Try a session id, words from its title, or leave it out for the latest.`);
  if (picked.note) io.err(picked.note);
  return { session: picked.session ?? readSession(picked.file), file: picked.file, flags };
}

async function searchCommand(argv, io) {
  const { words, flags } = parseArgs(argv, ['limit']);
  const query = words.join(' ').trim();
  if (!query) throw new Error(`What should it look for? ${io.self.say} search <words>`);
  const limit = Number(flags.limit) > 0 ? Number(flags.limit) : 20;
  const pro = await hasPro(io);
  const files = listSessions(io.env);
  // Free covers chats used in the last 7 days; Pro covers all time.
  const since = io.now() - FREE_HISTORY_MS;
  const results = searchSessions(pro ? files : files.filter((f) => f.mtimeMs >= since), query, { limit });
  const older = pro ? 0 : searchSessions(files.filter((f) => f.mtimeMs < since), query, { limit: 100 }).length;
  let olderLine = '';
  if (older > 0 && io.state) {
    track(io.env, io.state, 'pro_gate', 'search_history', io.now());
    if (proHintDue(io, 'search_history')) olderLine = `${older >= 100 ? '100+' : older} more ${older === 1 ? 'result is' : 'results are'} older than ${FREE_HISTORY_DAYS} days (Pro): ${io.self.say} pro`;
  }
  const scope = pro ? '' : ` from the last ${FREE_HISTORY_DAYS} days`;
  if (results.length === 0) {
    io.out([`No chat${scope} mentions "${query}".`, olderLine].filter(Boolean).join('\n'));
    return 0;
  }
  const f = io.formatters;
  const hl = (text) => {
    if (!io.color) return text;
    const re = new RegExp(query.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    return text.replace(re, (m) => `${BOLD}${m}${RESET}`);
  };
  const lines = [`${results.length} ${results.length === 1 ? 'chat' : 'chats'}${scope} ${results.length === 1 ? 'mentions' : 'mention'} "${query}"${results.length >= limit ? ' (showing the newest; --limit for more)' : ''}:`, ''];
  for (const { session, hits } of results) {
    const when = Number.isFinite(session.updated) ? `${f.formatDate(new Date(session.updated))} ${f.formatTime(new Date(session.updated))}` : '';
    lines.push(`${session.project ?? '?'} · ${when} · ${session.title} · ${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`);
    for (const hit of hits.slice(0, 3)) lines.push(`  ${hit.turn.n}. ${hit.where === 'prompt' ? 'You' : 'Claude'}: ${hl(hit.snippet)}`);
    lines.push(`  open: claude --resume ${session.id}`, '');
  }
  if (olderLine) lines.push(olderLine);
  io.out(lines.join('\n').trimEnd());
  return 0;
}

/**
 * 0.3.4, /ck-recall: what past chats said about <words>, as context for Claude (the skill runs this
 * before Claude reads the prompt). The same scope as search: 7 days free, every chat with Pro. The
 * chat in progress is left out. Always exits 0, so the skill never aborts.
 */
async function recallCommand(argv, io) {
  try {
    const { words, flags } = parseArgs(argv, ['limit']);
    const query = words.join(' ').trim();
    if (!query) {
      io.out('Nothing to look for. Type the words after the command, like: /ck-recall auth redirect bug');
      return 0;
    }
    const limit = Number(flags.limit) > 0 ? Math.min(Number(flags.limit), 10) : 5;
    const pro = await hasPro(io);
    const now = io.now();
    const files = listSessions(io.env);
    // The chat this runs in: the newest in this folder, if it was written to in the last half hour.
    const here = projectFolderName(io.cwd);
    const current = files.find((f) => f.folder === here);
    const pool = files.filter((f) => !(current && f === current && now - f.mtimeMs < 30 * 60 * 1000));
    const since = now - FREE_HISTORY_MS;
    const results = searchSessions(pro ? pool : pool.filter((f) => f.mtimeMs >= since), query, { limit });
    const older = pro ? 0 : searchSessions(pool.filter((f) => f.mtimeMs < since), query, { limit: 100 }).length;
    if (older > 0 && io.state) track(io.env, io.state, 'pro_gate', 'recall_history', now);
    const scope = pro ? 'all your chats' : `chats from the last ${FREE_HISTORY_DAYS} days`;
    const olderLine = older > 0
      ? `${older >= 100 ? '100+' : older} older ${older === 1 ? 'chat also matches' : 'chats also match'}; ClaudeKit Pro searches every chat (${io.self.say} pro).`
      : '';
    if (results.length === 0) {
      io.out([`No past chat (${scope}) mentions "${query}".`, olderLine].filter(Boolean).join('\n'));
      return 0;
    }
    const f = io.formatters;
    const clip = (text, max) => {
      const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
      return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
    };
    const parts = [`ClaudeKit found ${results.length} past ${results.length === 1 ? 'chat' : 'chats'} that mention "${query}" (${scope}).`];
    let used = parts[0].length;
    const BUDGET = 9000;
    for (const [i, { session, hits }] of results.entries()) {
      const when = Number.isFinite(session.updated) ? `${f.formatDate(new Date(session.updated))} ${f.formatTime(new Date(session.updated))}` : '';
      const block = [`\n### ${i + 1}. ${session.title} · ${session.project ?? '?'} · ${when} · claude --resume ${session.id}`];
      const seen = new Set();
      for (const hit of hits) {
        if (seen.has(hit.turn.n) || seen.size >= 2) continue;
        seen.add(hit.turn.n);
        block.push(`You: ${clip(hit.turn.prompt, 500)}`);
        if (hit.turn.reply) block.push(`Claude: ${clip(hit.turn.reply, 900)}`);
      }
      const rest = new Set(hits.map((h) => h.turn.n)).size - seen.size;
      if (rest > 0) block.push(`(${rest} more ${rest === 1 ? 'turn' : 'turns'} in this chat mention it)`);
      const text = block.join('\n');
      if (used + text.length > BUDGET) break;
      parts.push(text);
      used += text.length;
    }
    if (olderLine) parts.push(`\n${olderLine}`);
    io.out(parts.join('\n'));
  } catch (error) {
    io.out(`ClaudeKit couldn't search your chats: ${error?.message ?? error}`);
  }
  return 0;
}

function mapCommand(argv, io) {
  const { session } = needChat(argv, io);
  const f = io.formatters;
  const lines = [`${session.title} (${session.turns.length} prompts)`, ''];
  for (const turn of session.turns) {
    const at = Number.isFinite(turn.at) ? f.formatTime(new Date(turn.at)) : '';
    lines.push(`${String(turn.n).padStart(3)}. ${oneLine(plainPrompt(turn.prompt), 90)}  ${io.color ? DIM : ''}${at}${io.color ? RESET : ''}`);
  }
  lines.push('', `Export some: ${io.self.say} export ${session.id.slice(0, 8)} --turns 2-4`);
  io.out(lines.join('\n'));
  return 0;
}

/** Tags like <scheduled-task name="x"> read better as plain words in a one-line outline. */
function plainPrompt(text) {
  const task = text.match(/^<scheduled-task name="([^"]+)"/);
  if (task) return `Scheduled task: ${task[1]}`;
  return text.replace(/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/gi, ' ');
}

function render(session, flags) {
  const turns = selectTurns(session, parseTurns(typeof flags.turns === 'string' ? flags.turns : ''));
  const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'md';
  if (format === 'json') return { text: toJson(session, turns), ext: 'json', turns };
  if (format === 'txt' || format === 'text') return { text: toText(session, turns), ext: 'txt', turns };
  if (format !== 'md' && format !== 'markdown') throw new Error('Formats: md (default), json, txt');
  return { text: toMarkdown(session, turns), ext: 'md', turns };
}

async function exportCommand(argv, io) {
  const { session, file, flags } = needChat(argv, io);
  // Free: Markdown or text of a whole chat used in the last 7 days. Pro: any chat, JSON, --turns.
  const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'md';
  if ((format === 'json' || typeof flags.turns === 'string') && !(await requirePro(io, 'export'))) return 4;
  if (file.mtimeMs < io.now() - FREE_HISTORY_MS && !(await requirePro(io, 'export_history'))) return 4;
  const { text, ext, turns } = render(session, flags);
  if (flags.out === '-') {
    io.out(text);
    return 0;
  }
  const day = Number.isFinite(session.started) ? new Date(session.started).toISOString().slice(0, 10) : 'chat';
  const path = resolve(io.cwd, typeof flags.out === 'string' ? flags.out : `claude-chat-${day}-${slugify(session.title, 30)}.${ext}`);
  writeFileSync(path, text);
  io.out(`Saved ${turns.length} of ${session.turns.length} prompts with replies to ${path}`);
  return 0;
}

async function referenceCommand(argv, io) {
  if (!(await requirePro(io, 'reference'))) return 4;
  const { session, flags } = needChat(argv, io);
  const turns = selectTurns(session, parseTurns(typeof flags.turns === 'string' ? flags.turns : ''));
  const text = toReference(session, turns);
  if (flags.out === '-') {
    io.out(text);
    return 0;
  }
  const dir = referencesDir(io.env);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${session.id.slice(0, 8)}-${slugify(session.title, 30)}.md`);
  writeFileSync(path, text);
  io.out(`Saved "${session.title}" as a reference.\nIn Claude Code, type @${path} to bring it into any chat.`);
  return 0;
}

async function forkCommand(argv, io) {
  if (!(await requirePro(io, 'fork'))) return 4;
  const { session, flags } = needChat(argv, io);
  const args = ['--resume', session.id, '--fork-session'];
  const cwd = session.cwd && existsSync(session.cwd) ? session.cwd : io.cwd;
  if (flags.print) {
    io.out(`cd ${JSON.stringify(cwd)} && claude ${args.join(' ')}`);
    return 0;
  }
  io.out(`Opening a copy of "${session.title}". The original stays as it was.`);
  return spawnClaude(io, args, cwd);
}

function spawnClaude(io, args, cwd) {
  return spawnTool(io, 'claude', args, cwd, 'is Claude Code installed?');
}

function spawnTool(io, tool, args, cwd, hint) {
  return new Promise((resolveCode) => {
    let child;
    try {
      child = io.spawn(tool, args, { cwd });
    } catch {
      io.err(`Couldn't start "${tool}". Run it yourself: ${tool} ${args.map((a) => JSON.stringify(a)).join(' ')}`);
      resolveCode(1);
      return;
    }
    child.on('error', () => {
      io.err(`Couldn't start "${tool}" (${hint}). Run it yourself: ${tool} ${args.slice(0, 3).join(' ')}`);
      resolveCode(1);
    });
    child.on('exit', (code) => resolveCode(code ?? 0));
  });
}

function latestBrief(io) {
  const dir = briefsDir(io.env);
  if (!existsSync(dir)) return null;
  const here = basename(io.cwd);
  const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  const mine = files.filter((f) => f.startsWith(`${here}-`));
  const pick = (mine.length > 0 ? mine : files).at(-1);
  return pick ? join(dir, pick) : null;
}

async function briefCommand(argv, io) {
  const { flags } = parseArgs(argv, ['to']);
  const path = latestBrief(io);
  if (!path) {
    io.out('No Handoff Brief yet. In Claude Code, type /ck-handoff to write one.');
    return 0;
  }
  if (flags.path) {
    io.out(path);
    return 0;
  }
  const text = readFileSync(path, 'utf8');
  if (flags.start) {
    if (!(await requirePro(io, 'brief_start'))) return 4;
    io.out(`Starting a new Claude Code session from ${path}`);
    return spawnClaude(io, [`Continue from this handoff brief:\n\n${text}`], io.cwd);
  }
  // 0.3.4: carry on in OpenAI's Codex CLI when Claude is out (Pro, like --start).
  if (typeof flags.to === 'string') {
    if (flags.to.toLowerCase() !== 'codex') throw new Error(`brief --to works with codex for now. Got "${flags.to}".`);
    if (!(await requirePro(io, 'brief_start'))) return 4;
    io.out(`Starting Codex from ${path}`);
    return spawnTool(io, 'codex', [`Continue from this handoff brief. It was written by Claude for the same project; pick up the work where it stops.\n\n${text}`], io.cwd, 'is the Codex CLI installed? npm install -g @openai/codex');
  }
  io.out(`${text.trimEnd()}\n\n(${path})\nContinue in a new session: ${io.self.say} brief --start · or in Codex: ${io.self.say} brief --to codex`);
  return 0;
}

async function backupCommand(argv, io) {
  const { words, flags } = parseArgs(argv);
  const off = flags.auto === 'off' || words[0] === 'off';
  // The automatic backup's hook runs with --quiet after every session: without Pro it stays quiet.
  // A backup someone runs within a day of the deletion warning counts as that warning's click-through
  // (the session-end hook's --quiet run doesn't).
  const warned = Date.parse(io.state?.expiryWarnedAt ?? '');
  const afterWarning = flags.quiet !== true && Number.isFinite(warned) && io.now() - warned < 86_400_000;
  const feature = flags.auto !== undefined ? 'backup_auto' : afterWarning ? 'backup_warning' : 'backup';
  if (!off && !(await requirePro(io, feature, { silent: flags.quiet === true }))) return flags.quiet ? 0 : 4;
  if (flags.auto !== undefined) return autoBackup(words, flags, io);
  const dir = resolve(io.cwd, words[0] ?? defaultBackupDir(io.env));
  const manifestPath = join(dir, '.claudekit-backup.json');
  let manifest = { v: 1, chats: {} };
  try {
    manifest = { v: 1, chats: {}, ...JSON.parse(readFileSync(manifestPath, 'utf8')) };
  } catch {
    // First backup into this folder.
  }
  let saved = 0;
  let total = 0;
  for (const file of listSessions(io.env)) {
    const known = manifest.chats[file.id];
    if (known && known.size === file.size && known.mtimeMs === file.mtimeMs && existsSync(join(dir, known.file))) {
      total += 1;
      continue;
    }
    let session;
    try {
      session = readSession(file);
    } catch {
      continue;
    }
    if (session.turns.length === 0) continue;
    const day = Number.isFinite(session.started) ? new Date(session.started).toISOString().slice(0, 10) : 'undated';
    const rel = join(slugify(session.project ?? file.folder, 40), `${day}-${slugify(session.title, 40)}-${file.id.slice(0, 8)}.md`);
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), toMarkdown(session));
    if (known && known.file !== rel) rmSync(join(dir, known.file), { force: true });
    manifest.chats[file.id] = { size: file.size, mtimeMs: file.mtimeMs, file: rel };
    saved += 1;
    total += 1;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  if (!flags.quiet) {
    io.out(`Backed up ${saved} new or changed ${saved === 1 ? 'chat' : 'chats'} to ${dir} (${total} in all, one Markdown file each).\nClaude Code deletes chats after 30 days by default; these copies stay. Search them anytime with: ${io.self.say} search <words>`);
  }
  return 0;
}

function autoBackup(_words, flags, io) {
  const off = flags.auto === 'off' || flags.off === true || _words[0] === 'off';
  const { settings, exists } = readSettings(io.env);
  const result = off ? removeOurHooks(settings) : addSessionEndHook(settings, `${io.self.run} backup --quiet`);
  if (result.changed) writeSettings(io.env, result.settings, { exists });
  io.out(off ? 'Automatic chat backup is off.' : `Automatic chat backup is on: after every Claude Code session, new and changed chats are saved to ${defaultBackupDir(io.env)}. Turn off: ${io.self.say} backup --auto off`);
  return 0;
}

function pinsFile(io) {
  return join(pinsDir(io.env), `${basename(io.cwd)}.md`);
}

function pinsCommand(argv, io) {
  const { flags } = parseArgs(argv);
  const dir = pinsDir(io.env);
  if (flags.all) {
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
    if (files.length === 0) {
      io.out('No pins yet. In Claude Code, type /ck-pin to pin the last answer.');
      return 0;
    }
    const lines = ['Pins by folder:'];
    for (const file of files) {
      const count = (readFileSync(join(dir, file), 'utf8').match(/^## /gm) ?? []).length;
      lines.push(`  ${file.slice(0, -3).padEnd(30)} ${count} ${count === 1 ? 'pin' : 'pins'}`);
    }
    io.out(lines.join('\n'));
    return 0;
  }
  const path = pinsFile(io);
  if (!existsSync(path)) {
    io.out(`No pins for ${basename(io.cwd)} yet. In Claude Code, type /ck-pin to pin the last answer, or: ${io.self.say} pin "text"`);
    return 0;
  }
  io.out(`${readFileSync(path, 'utf8').trimEnd()}\n\n(${path})`);
  return 0;
}

function pinCommand(argv, io) {
  const { words } = parseArgs(argv);
  const text = words.join(' ').trim();
  if (!text) throw new Error(`What should it pin? ${io.self.say} pin "the text to keep"`);
  const path = pinsFile(io);
  mkdirSync(pinsDir(io.env), { recursive: true });
  const f = io.formatters;
  const now = new Date(io.now());
  appendFileSync(path, `${existsSync(path) ? '\n' : ''}## ${oneLine(text, 60)} · ${f.formatDate(now)} ${f.formatTime(now)}\n${text}\n`);
  io.out(`Pinned to ${path}`);
  return 0;
}

// ---------------------------------------------------------------- prompts and tokens

async function promptsCommand(argv, io) {
  const [sub = 'list', ...rest] = argv;
  const installed = readInstalled(io.env);
  if (sub === 'list') {
    const groups = { core: [], pack: [], mine: [] };
    for (const [name, rec] of Object.entries(installed.skills)) (groups[rec.kind] ?? groups.mine).push(name);
    if (Object.keys(installed.skills).length === 0) {
      io.out(`No /ck- commands yet. Set them up with: ${io.self.say} setup`);
      return 0;
    }
    const describe = (name) => {
      try {
        return oneLine(skillDescription(readFileSync(join(skillsDir(io.env), name, 'SKILL.md'), 'utf8')), 70);
      } catch {
        return '';
      }
    };
    const lines = ['Type these in Claude Code:'];
    if (groups.core.length) lines.push('', 'ClaudeKit', ...groups.core.map((n) => `  /${n.padEnd(34)} ${describe(n)}`));
    if (groups.pack.length) lines.push('', 'Prompt packs', ...groups.pack.map((n) => `  /${n}`));
    if (groups.mine.length) lines.push('', 'Yours', ...groups.mine.map((n) => `  /${n}`));
    lines.push('', `Add your own: ${io.self.say} prompts add "name" "the prompt"   ·   more packs: ${io.self.say} prompts packs`);
    io.out(lines.join('\n'));
    return 0;
  }
  if (sub === 'packs') {
    const have = new Set(Object.values(installed.skills).filter((r) => r.kind === 'pack').map((r) => r.pack));
    const lines = ['Free prompt packs (the same as in the ClaudeKit extension):'];
    for (const p of packList()) lines.push(`  ${p.id.padEnd(12)} ${p.name} · ${p.count} prompts · for ${p.audience}${have.has(p.id) ? '  ✓ added' : ''}`);
    lines.push('', `Add one: ${io.self.say} prompts pack <name>   ·   take one out: ${io.self.say} prompts pack <name> --remove`);
    io.out(lines.join('\n'));
    return 0;
  }
  if (sub === 'pack') {
    const { words, flags } = parseArgs(rest);
    const id = words[0];
    const skills = packSkills(id);
    if (flags.remove) {
      const removed = removeSkills(io.env, installed, skills.map((s) => s.name));
      writeInstalled(io.env, installed);
      io.out(`Removed ${removed.length} prompts of the ${id} pack.`);
      return 0;
    }
    const { written, skipped } = installSkills(io.env, installed, skills);
    writeInstalled(io.env, installed);
    io.out(`Added ${written.length} commands: ${written.map((n) => `/${n}`).join(', ')}${skipped.length ? `\nKept ${skipped.length} of your own with the same name.` : ''}`);
    return 0;
  }
  if (sub === 'add') {
    const { words } = parseArgs(rest);
    const [name, ...textWords] = words;
    if (!name) throw new Error(`Give it a name: ${io.self.say} prompts add "name" "the prompt" (or pipe the prompt in)`);
    let text = textWords.join(' ').trim();
    if (!text && !io.stdinIsTTY) text = (await io.readStdin()).trim();
    if (!text) throw new Error(`Add the prompt after the name, or pipe it in: ${io.self.say} prompts add "${name}" "the prompt"`);
    const skill = myPromptSkill(name, text);
    if (installed.skills[skill.name] && installed.skills[skill.name].kind !== 'mine') throw new Error(`/${skill.name} is one of ClaudeKit's; pick another name.`);
    const { written, skipped } = installSkills(io.env, installed, [skill]);
    writeInstalled(io.env, installed);
    if (skipped.length) throw new Error(`You already have /${skill.name} that ClaudeKit didn't make; pick another name.`);
    io.out(`Saved. Type /${written[0]} in Claude Code.`);
    return 0;
  }
  if (sub === 'remove') {
    const name = rest.join(' ').trim().replace(/^\//, '');
    const target = name.startsWith('ck-') ? name : skillName(name);
    const removed = removeSkills(io.env, installed, [target]);
    writeInstalled(io.env, installed);
    io.out(removed.length ? `Removed /${target}.` : `No /${target} made by ClaudeKit.`);
    return 0;
  }
  if (sub === 'show') {
    const name = rest.join(' ').trim().replace(/^\//, '');
    const target = name.startsWith('ck-') ? name : skillName(name);
    const path = join(skillsDir(io.env), target, 'SKILL.md');
    if (!existsSync(path)) throw new Error(`No /${target}.`);
    io.out(`${skillBody(readFileSync(path, 'utf8'))}\n\n(${path})`);
    return 0;
  }
  throw new Error(`prompts: list, add, remove, show, packs, pack <name>`);
}

async function tokensCommand(argv, io) {
  const { words } = parseArgs(argv);
  const parts = [];
  if (words.length > 0) {
    for (const file of words) {
      const path = resolve(io.cwd, file);
      if (!existsSync(path)) throw new Error(`No file ${file}`);
      parts.push({ label: file, text: readFileSync(path, 'utf8') });
    }
  } else if (!io.stdinIsTTY) {
    parts.push({ label: 'input', text: await io.readStdin() });
  } else {
    throw new Error(`Give a file or pipe text in: ${io.self.say} tokens notes.md   ·   pbpaste | ${io.self.say} tokens`);
  }
  const lines = parts.map(({ label, text }) => `${countWords(text).toLocaleString('en-US')} words · ≈${estimateTokens(text).toLocaleString('en-US')} tokens${parts.length > 1 || words.length ? `  ${label}` : ''}`);
  lines.push('An estimate: Claude counts tokens its own way.');
  io.out(lines.join('\n'));
  return 0;
}

// ---------------------------------------------------------------- Pro: licence, checkout, telemetry

const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

async function activateCommand(argv, io) {
  const { words } = parseArgs(argv);
  const token = (words[0] ?? '').trim();
  if (!token) throw new Error(`Paste your key after the command: ${io.self.say} activate <key>. Get one from the ClaudeKit popup (Use Pro in your terminal), or with: ${io.self.say} pro`);
  if (teamCode(token)) return activateTeamCode(token, io);
  const checked = checkKey(token, io.now());
  if (!checked.ok && checked.reason !== 'expired') throw new Error("That isn't a ClaudeKit Pro key. Copy it again from the ClaudeKit popup: Use Pro in your terminal.");
  if (!checked.ok) {
    io.out(`That key ended on ${fmtDay(checked.payload.exp)}. Copy a new one from the ClaudeKit popup, or keep Pro: ${io.self.say} pro`);
    return 1;
  }
  saveKey(token, io.env);
  if (io.state) {
    track(io.env, io.state, 'key_activated', checked.payload.trial ? 'trial' : 'paid', io.now());
    // A key pasted from the popup: this terminal is linked to the browser extension.
    track(io.env, io.state, 'signal', 'linked_extension', io.now());
  }
  io.out(`ClaudeKit Pro is on in this terminal${checked.payload.trial ? ' for your free trial' : ''}, until ${fmtDay(checked.payload.exp)}. The key is checked on this computer; it renews by itself while your Pro does.`);
  return 0;
}

/** A Team Pro code (CK-TEAM-…) from the team's admin: it's redeemed for this terminal's install id, then the key is fetched. */
async function activateTeamCode(code, io) {
  const state = io.state ?? loadTerminal(io.env, io.now());
  const installId = ensureInstallId(io, state);
  const redeemed = await redeemTeamCode(io.env, io.fetch, installId, code);
  if (!redeemed.ok) {
    io.out(redeemed.error);
    return 1;
  }
  const token = await fetchKeyFor(io.env, io.fetch, installId);
  const checked = token ? checkKey(token, io.now()) : null;
  if (!checked?.ok) {
    io.out(`Your team code is saved, but the key didn't arrive. Try again in a minute: ${io.self.say} pro check`);
    return 1;
  }
  saveKey(token, io.env);
  track(io.env, state, 'key_activated', 'team', io.now());
  io.out(`Team Pro is on in this terminal until ${fmtDay(checked.payload.exp)}. The key is checked on this computer and renews by itself while your team's Pro does.`);
  return 0;
}

/** The install id this terminal uses for a checkout or a team code, made once and kept. */
function ensureInstallId(io, state) {
  if (!state.installId) {
    state.installId = `ckx_${randomBytes(16).toString('hex')}`;
    saveTerminal(state, io.env);
  }
  return state.installId;
}

function licenseCommand(argv, io) {
  const { flags } = parseArgs(argv);
  if (flags.forget) {
    forgetKey(io.env);
    io.out('Removed the Pro key from this terminal.');
    return 0;
  }
  const status = proStatus(io.env, io.state ?? loadTerminal(io.env, io.now()), io.now());
  if (io.state) track(io.env, io.state, 'license', status.via === 'key' ? (status.trial ? 'trial' : 'pro') : status.via === 'grandfather' ? 'grandfather' : status.key === 'expired' ? 'expired' : 'free', io.now());
  if (status.via === 'key') io.out(`ClaudeKit Pro${status.trial ? ' (free trial)' : ''} is on until ${fmtDay(status.exp)}.`);
  else if (status.via === 'grandfather') io.out(`Pro features are free for you until ${fmtDay(GRANDFATHER_UNTIL)}, because you used ClaudeKit in the terminal before 0.3.0. Keep them after that: ${io.self.say} pro`);
  else if (status.key === 'expired') io.out(`Your Pro key ended on ${fmtDay(status.exp)}. Copy a new one from the ClaudeKit popup, or: ${io.self.say} pro`);
  else io.out(`Free. Pro adds the run-out time from 20% and replies left, notify, all-time search and export, backup, fork and reference: ${io.self.say} pro`);
  return 0;
}

async function proCommand(argv, io) {
  const { words, flags } = parseArgs(argv);
  const state = io.state ?? loadTerminal(io.env, io.now());
  const status = proStatus(io.env, state, io.now());
  if (status.via === 'key' && !flags.check) {
    io.out(`ClaudeKit Pro${status.trial ? ' (free trial)' : ''} is on in this terminal until ${fmtDay(status.exp)}.`);
    return 0;
  }
  // A checkout from the terminal uses its own install id, kept so the key can be picked up later.
  ensureInstallId(io, state);
  if (flags.check || words[0] === 'check') return pickUpKey(io, state, 1);
  const period = words[0] === 'monthly' ? 'monthly' : 'yearly';
  const offer = await fetchOffer(io.env, io.fetch);
  const url = `${apiBase(io.env)}/v1/billing/checkout?period=${period}&installId=${state.installId}&source=terminal`;
  io.out([
    'ClaudeKit Pro: the run-out time from 20% and replies left, "Claude is back" notifications, all-time search and export, backups, fork and reference chats in the terminal, plus everything Pro in the browser extension. One licence.',
    offer ? offerLine(offer) : 'Prices: claudekit.app/pricing',
    '',
    `Checkout (${period}${period === 'yearly' ? `; monthly: ${io.self.say} pro monthly` : ''}):`,
    url,
    '',
    'Already have Pro in the browser extension? Open its popup → Use Pro in your terminal → copy the key, then:',
    `${io.self.say} activate <key>`,
  ].join('\n'));
  track(io.env, state, 'upgrade_open', 'pro_command', io.now());
  track(io.env, state, 'checkout_start', period, io.now());
  if (flags['no-open'] || io.stdinIsTTY === false) return 0;
  // Send the checkout counts now: the wait below can last 20 minutes and is usually ended with
  // Ctrl+C, which skips the send after the command (Dec 5: they sat in the queue).
  await flush(io.env, state, VERSION, io.fetch, 1500);
  state.lastFlush = new Date(io.now()).toISOString();
  saveTerminal(state, io.env);
  io.openUrl?.(url);
  io.out('\nOpened it in your browser. Waiting for the payment to finish… (Ctrl+C to stop; pick the key up later with: ' + `${io.self.say} pro check)`);
  return pickUpKey(io, state, 300);
}

/** Ask for the key every 4 seconds (up to `tries` times); activate it when it arrives. */
async function pickUpKey(io, state, tries) {
  for (let i = 0; i < tries; i += 1) {
    const token = await fetchKeyFor(io.env, io.fetch, state.installId);
    const checked = token ? checkKey(token, io.now()) : null;
    if (checked?.ok) {
      saveKey(token, io.env);
      track(io.env, state, 'key_activated', checked.payload.trial ? 'trial' : 'paid', io.now());
      io.out(`ClaudeKit Pro is on in this terminal until ${fmtDay(checked.payload.exp)}. Thank you!`);
      return 0;
    }
    if (i < tries - 1) await io.sleep(4000);
  }
  io.out(tries > 1 ? `No payment yet. When it's done, run: ${io.self.say} pro check` : `No Pro for this terminal's checkout yet. Finish the payment, then run this again.`);
  return 1;
}

function telemetryCommand(argv, io) {
  const { words } = parseArgs(argv);
  const state = io.state ?? loadTerminal(io.env, io.now());
  const what = words[0] ?? 'status';
  if (what === 'off') {
    state.telemetry = false;
    state.noticeShown = { ...state.noticeShown, telemetry: true };
    saveTerminal(state, io.env);
    clearQueue(io.env);
    io.skipTracking = true;
    io.out('Usage counts are off. Nothing more is sent from this terminal.');
    return 0;
  }
  if (what === 'on') {
    state.telemetry = true;
    state.noticeShown = { ...state.noticeShown, telemetry: true };
    saveTerminal(state, io.env);
    io.out('Usage counts are on: which commands run, never your chats, code, file paths or keys. Off again: ' + `${io.self.say} telemetry off`);
    return 0;
  }
  const blocked = ['DO_NOT_TRACK', 'CI'].filter((name) => {
    const v = io.env[name];
    return typeof v === 'string' && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  });
  io.out(state.telemetry === false
    ? 'Usage counts are off.'
    : blocked.length
      ? `Usage counts are off here (${blocked.join(', ')} is set).`
      : `Usage counts are on (anonymous: which commands run, never your chats, code, file paths or keys). Turn off: ${io.self.say} telemetry off`);
  return 0;
}
