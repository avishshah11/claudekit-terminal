// Every claudekit-terminal command. `run(argv, io)` returns an exit code; all I/O goes through
// `io` so tests can run commands against a temp folder.

import { spawn as nodeSpawn, execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, appendFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { DOCS, HELP, VERSION } from './docs.js';
import { bar, formatDuration, formatShare, makeFormatters, oneLine } from './format.js';
import {
  chatWeekCost,
  currentPromptCost,
  sameWindow,
  shortHash,
  daysWithoutLimit,
  familyLabel,
  forecast,
  modelCosts,
  repliesLeft,
  weekRecap,
  weeklyForecast,
} from './insights.js';
import { appDir, briefsDir, claudeDir, defaultBackupDir, home, installedPath, kitDir, pinsDir, projectFolderName, referencesDir, skillsDir } from './paths.js';
import { addSessionEndHook, hasOurHook, isOurCommand, removeOurHooksFor } from './settings.js';
import { ALERT_HOOK_EVENTS, DAILY_HOOK_EVENT, DAILY_HOOK_TIMEOUT_S, PACKAGE, inStep, installSkills, readInstalled, readSettings, remove, removeSkills, selfCommand, setup, writeInstalled, writeSettings } from './setup.js';
import { addHook } from './settings.js';
import { desktopNotify } from './notify.js';
import { dueLimitAlerts, limitAlertText } from './limit-alerts.js';
import { ALERT_MODES, DEFAULT_FINISHED_AFTER_S, alertMode, attendedEntrypoint, finishedAfterMs, hookAlert, lastPromptAt, loadRecent, saveRecent } from './hook-alerts.js';
import { appCommand, checkForUpdate, compareVersions, installApp, runningFromApp } from './update.js';
import { BACK_TEXT, BACK_TITLE, armAlert, backTime, clearAlert, fireMissedAlert, readAlert, waitForAlert } from './alert.js';
import { PACK_IDS, myPromptSkill, packList, packSkills, skillBody, skillDescription, skillName } from './skills.js';
import { historyEnabled, latestReading, loadState, localDay, readingFromInput, recordReading } from './state.js';
import { WHERE_NOTHING, deletionSentence, sinceYesterdayLine, weekMoves, weekPeaks, whereLines, windowStart, yesterdayMove } from './where.js';
import { DEFAULT_PRESET, FALLBACK, PRESETS, colorEnabled, formatStatusLine, parseInput, readPreset } from './statusline.js';
import { countWords, estimateTokens } from './tokens.js';
import { checkKey, forgetKey, saveKey } from './license.js';
import { backgroundRenewalDue, fetchKeyFor, fetchOffer, gateLines, offerLine, proStatus, redeemTeamCode, renewKey, teamCode } from './pro.js';
import {
  REMOVE_REASONS,
  SITE_NOTICE,
  TELEMETRY_NOTICE,
  apiBase,
  clearQueue,
  flagNames,
  flush,
  flushDue,
  readRef,
  readRemoveReason,
  sendNow,
  setupErrorDetail,
  setupErrorKind,
  statusSignals,
  telemetryAllowed,
  track,
} from './telemetry.js';
import { GRANDFATHER_UNTIL, loadTerminal, saveTerminal } from './terminal-state.js';
import { expiringChats, expiryLine, lastEntrypoint } from './cleanup.js';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  chatSummary,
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
    notify: (title, message) => {
      desktopNotify(title, message);
      if (process.stdout.isTTY) process.stdout.write('\x07');
    },
    // From the status line: no terminal bell (it would land in the line itself), and started on its
    // own, because the status line exits right after printing.
    quietNotify: (title, message) => {
      desktopNotify(title, message, { detached: true });
    },
    // From a hook (0.4): waits for the notifier, so the background hook doesn't exit before it.
    hookNotify: (title, message) => desktopNotify(title, message),
    // A yes/no question at a terminal (setup); null when nobody can answer.
    ask: process.stdin.isTTY ? (question) => askLine(question) : null,
    self: selfCommand(),
    formatters: makeFormatters(),
    fetch: globalThis.fetch,
    openUrl: (url) => openInBrowser(url),
    // An armed "Claude is back" alert waits in its own detached process (0.3.4).
    startWaiter: () => {
      try {
        backgroundJob('__wait');
      } catch {
        // The status line fires it later if no waiter runs.
      }
    },
    // The status line's once-a-day counts are sent by a detached copy, so it never waits on the network.
    flushInBackground: () => {
      try {
        backgroundJob('__flush');
      } catch {
        // Next time.
      }
    },
    // 0.5.1: a Pro key near or past its end is renewed by a detached copy, so the status line never waits.
    renewInBackground: () => {
      try {
        backgroundJob('__renew');
      } catch {
        // Next time.
      }
    },
  };
}

/**
 * A copy of this command running on its own after this one exits (the "Claude is back" waiter, the
 * counts). 0.4.2: no console window on Windows (windowsHide), and a failed start is never an error.
 */
function backgroundJob(command) {
  const child = nodeSpawn(process.execPath, [fileURLToPath(new URL('../bin/claudekit-terminal.js', import.meta.url)), command], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on?.('error', () => {});
  child.unref();
}

function openInBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    const child = nodeSpawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on?.('error', () => {});
    child.unref();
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

/**
 * One line typed at the terminal. 0.4.2: end of input (Ctrl+D, or a closed stdin) answers null,
 * "no answer", and each question then does what it does when nobody can answer.
 */
export function askLine(question, { stdin = process.stdin, stdout = process.stdout } = {}) {
  return new Promise((resolveAnswer) => {
    stdout.write(question);
    if (stdin.readableEnded || stdin.destroyed) {
      stdout.write('\n');
      resolveAnswer(null);
      return;
    }
    let done = false;
    const finish = (answer) => {
      if (done) return;
      done = true;
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('close', onEnd);
      stdin.off('error', onEnd);
      stdin.pause();
      resolveAnswer(answer);
    };
    const onData = (chunk) => finish(String(chunk).trim());
    const onEnd = () => {
      stdout.write('\n');
      finish(null);
    };
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
    stdin.once('end', onEnd);
    stdin.once('close', onEnd);
    stdin.once('error', onEnd);
    stdin.resume();
  });
}

const COMMANDS = {
  statusline: statusLineCommand,
  setup: setupCommand,
  remove: removeCommand,
  uninstall: removeCommand,
  usage: usageCommand,
  week: weekCommand,
  where: whereCommand,
  notify: notifyCommand,
  alerts: alertsCommand,
  line: lineCommand,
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
    // 0.4.2: up to 10 s for each batch of 50, and the rest of a long queue after it (4 batches at most).
    const state = loadTerminal(io.env, io.now());
    for (let i = 0; i < 4 && (await flush(io.env, state, VERSION, io.fetch)) === 50; i += 1);
    await checkForUpdate({ env: io.env, version: VERSION, fetch: io.fetch, spawn: io.spawn, now: io.now() });
    return 0;
  },
  // 0.5.1: the status line's background key renewal (quiet; never removes the saved key).
  __renew: async (_args, io) => {
    await renewKey(io.env, io.fetch, io.now());
    return 0;
  },
  // The background waiter for an armed "Claude is back" alert (0.3.4).
  __wait: (_args, io) => waitForAlert({ env: io.env, now: io.now, sleep: io.sleep, notify: io.notify, text: (alert) => backText(io, alert) }).then(() => 0, () => 0),
  // 0.5.0: Claude Code's SessionStart hook: the once-a-day "since yesterday" line, shown to you.
  __since: (_args, io) => sinceFromHook(io),
  // Started by the daily update check through npx: this newer version refreshes setup's own copy
  // and its /ck- commands, quietly. Only when setup made that copy.
  __refresh: (_args, io) => refreshApp(io),
  // 0.4: the Claude Code plugin's SessionStart hook. Sets ClaudeKit up on first use, then stays quiet.
  '__plugin-start': (args, io) => pluginStart(args, io),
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
        // No answer (Ctrl+D): nothing is set up, as when nobody can answer.
        if (answer !== null && !/^n/i.test(answer.trim())) return run(['setup'], io);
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
  if (first === '__flush' || first === '__renew' || first === '__refresh' || first === '__wait' || first === '__plugin-start' || first === '__since' || first === 'version') return command(rest, io);
  // 0.4: the Stop and Notification hooks run on every reply: no notices, no counts, never in the way.
  if (first === 'alerts' && rest.includes('--hook')) return alertsFromHook(io);
  // A hook Claude Code still holds after ClaudeKit was removed in this session: nothing, and no
  // ~/.claudekit made again (remove --all deleted it).
  if (rest.includes('--hook') && !existsSync(installedPath(io.env))) return 0;
  const state = loadTerminal(io.env, io.now());
  io.state = state;
  // A hook's output reaches nobody: notices wait for a command someone runs.
  if (!rest.includes('--hook')) showNotices(io, state, first);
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
    if (['setup', 'pro', 'activate', 'remove', 'uninstall'].includes(first) || flushDue(io.env, io.state, io.now())) {
      // An attempt counts even if it fails, so an offline terminal doesn't wait on every command.
      io.state.lastFlush = new Date(io.now()).toISOString();
      saveTerminal(io.state, io.env);
      // 0.4.2: sent by a background job that may take its time (10 s), so nobody waits on the network and a
      // slow answer doesn't cut the batch short. remove sends its own counts first (sendNow), so ~/.claudekit
      // can go; what's left is sent by the next run if the folder is still there.
      if (io.flushInBackground && telemetryAllowed(io.env, io.state)) io.flushInBackground();
      else await flush(io.env, io.state, VERSION, io.fetch, 1500);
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
  // 0.4.2: the first command after setup, if the status line has recorded no reading
  // yet: it never ran, or it ran with an API key (no limits). One line, once; a person ran this command.
  if (state.lineNotice === 'due' && !['setup', 'remove', 'uninstall', 'telemetry', 'statusline'].includes(command)) {
    const seen = state.lineSeen;
    if (!seen) {
      io.err(LINE_MISSING(io.self.say));
      track(io.env, state, 'notice', 'line_missing', io.now());
    } else if (!seen.limits && seen.reply) {
      // A reply came and still no limits: an API key, or a Team or Enterprise seat.
      io.err(LINE_API);
      track(io.env, state, 'notice', 'line_api', io.now());
    }
    // It ran but no reply yet: nothing to say yet, so the next command looks again.
    if (!seen || seen.limits || seen.reply) {
      state.lineNotice = 'done';
      changed = true;
    }
  }
  // 0.4 (Marketing, Dec 10): a 0.3 setup that updated itself has no Stop/Notification hooks (an
  // update never adds them), so say once that the alerts exist.
  if (!state.noticeShown.alerts04 && !['alerts', 'setup', 'remove', 'uninstall', 'telemetry'].includes(command)) {
    if (missingAlertHooks(io.env, state)) {
      io.err(ALERTS_NEWS(io.self.say));
      track(io.env, state, 'notice', 'alerts_04', io.now());
    }
    state.noticeShown.alerts04 = true;
    changed = true;
  }
  if (changed) saveTerminal(state, io.env);
}

const ALERTS_NEWS = (say) => `New in 0.4: a desktop alert when Claude finishes or needs you. Turn it on: ${say} alerts on`;

/** Set up (by any version) without the 0.4 alert hooks, and alerts not turned off. */
function missingAlertHooks(env, terminal) {
  try {
    if (alertMode(terminal) === 'off') return false;
    const installed = readInstalled(env);
    if (typeof installed.command !== 'string' || !installed.command) return false;
    return !hasOurHook(readSettings(env).settings, 'Stop');
  } catch {
    return false;
  }
}

/**
 * The same news on the status line, for its first hour after the update (people with a status line
 * rarely run a command). Settings are read only until it's settled, never on every redraw after.
 */
function alertsNewsSegment(io, terminal, now) {
  try {
    const seen = terminal.noticeShown?.alertsLine;
    if (seen === 'done') return null;
    const settle = () => {
      terminal.noticeShown = { ...(terminal.noticeShown ?? {}), alertsLine: 'done' };
      saveTerminal(terminal, io.env);
      return null;
    };
    if (!missingAlertHooks(io.env, terminal)) return settle();
    if (!seen) {
      terminal.noticeShown = { ...(terminal.noticeShown ?? {}), alertsLine: new Date(now).toISOString() };
      saveTerminal(terminal, io.env);
    } else if (now - Date.parse(seen) >= 3_600_000) {
      return settle();
    }
    return ALERTS_NEWS(readInstalled(io.env).say || `npx ${PACKAGE}`);
  } catch {
    return null;
  }
}

/**
 * This terminal's Pro status; a key that has ended or ends within 5 days is renewed first. `renewal` says
 * what the renewal found ('offline': ClaudeKit couldn't be reached, so an ended key may still be paid for).
 * 0.5.1: every place that reads Pro for a person goes through here (the status line starts it in the
 * background instead), not only the Pro-only commands.
 */
async function currentPro(io, state) {
  const status = proStatus(io.env, state, io.now());
  if (status.key === 'expired' || (status.via === 'key' && Date.parse(status.exp) - io.now() < 5 * 86_400_000)) {
    const renewal = await renewKey(io.env, io.fetch, io.now());
    if (renewal === 'renewed') return { ...proStatus(io.env, state, io.now()), renewal };
    return { ...status, renewal };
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

/**
 * The % a limit shows: the status line and usage print it rounded, so the forecast thresholds read the
 * same number (0.5.1: at 69.5% the line said "70%" with no free forecast).
 */
const shownPercent = (value) => (Number.isFinite(value) ? Math.round(value) : NaN);

/** The run-out forecast for one limit, if this terminal may show it at this level. */
function forecastFor(readings, cur, key, pro) {
  if (!pro && !(shownPercent(cur?.[key]) >= FREE_FORECAST_FROM)) return null;
  if (key === 'w') return weeklyForecastFor(cur, cur?.t, pro);
  return forecast(readings, cur, key);
}

// 0.4: the weekly run-out time, or the % the week reaches by its reset: free from 70% used, Pro from
// 20% (the same rule as the 5-hour forecast).
export const PRO_FORECAST_FROM = 20;

function weeklyForecastFor(cur, now, pro) {
  const from = pro ? PRO_FORECAST_FROM : FREE_FORECAST_FROM;
  if (!(shownPercent(cur?.w) >= from)) return null;
  return weeklyForecast(cur, now);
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
    // 0.5.1: a key near or past its end renews in the background; the next redraw shows the result.
    if (io.renewInBackground && backgroundRenewalDue(io.env, terminal.keyRenewTriedAt, now)) {
      terminal.keyRenewTriedAt = new Date(now).toISOString();
      saveTerminal(terminal, io.env);
      io.renewInBackground();
    }
  } catch {
    terminal = null;
  }
  let insights = null;
  let reading = null;
  let readings = [];
  if (historyEnabled(argv, io.env)) {
    try {
      const recorded = recordReading(data, now, io.env);
      reading = recorded.reading;
      readings = recorded.state.readings;
      insights = {
        promptCost: currentPromptCost(readings, reading),
        // Free shows the run-out time from 70% used; Pro from 20%, plus replies left.
        forecast: forecastFor(readings, reading, 'h', pro),
        repliesLeft: pro ? repliesLeft(readings, reading) : null,
      };
    } catch {
      insights = null;
    }
  }
  try {
    // The weekly forecast and the 70/90% alerts need only this reading, so they work with --no-history too.
    reading = reading ?? readingFromInput(data, now);
    insights = { ...(insights ?? {}), weekForecast: weeklyForecastFor(reading, now, pro) };
  } catch {
    // Never in the way of the line.
  }
  if (terminal) noteLineSeen(io, terminal, data, now);
  if (terminal) dailyStatusCount(io, terminal, data, now);
  // An armed "Claude is back" alert that's due with no waiter left (say, after a restart).
  try {
    fireMissedAlert(io.env, { now, notify: io.quietNotify ?? io.notify, text: (alert) => backText(io, alert) });
  } catch {
    // Never in the way of the line.
  }
  let handoffHint = false;
  try {
    handoffHint = existsSync(join(skillsDir(io.env), 'ck-handoff', 'SKILL.md'));
  } catch {
    handoffHint = false;
  }
  if (terminal && reading) limitAlertsFromLine(io, terminal, reading, readings, pro, handoffHint, now);
  const note = terminal && reading ? limitNoteFor(io, terminal, reading, pro, now) : null;
  const line = formatStatusLine(data, {
    now,
    color,
    insights,
    handoffHint,
    notice: terminal ? [statusNotice(terminal, now), alertsNewsSegment(io, terminal, now)].filter(Boolean).join(' │ ') || null : null,
    expiry: terminal ? expirySegment(io, terminal, now) : null,
    preset: linePreset(argv, terminal),
    width: paneWidth(io.env),
    formatTime: io.formatters.formatTime,
    formatWeekday: io.formatters.formatWeekday,
    formatHour: io.formatters.formatHour,
    limitNote: note?.text ?? null,
  });
  // The gate takes the week's one Pro mention only when it's on the line (a narrow window drops it first).
  if (note?.gate && line.includes(note.text)) {
    try {
      if (!sameMention(terminal, 'gate_line', note.reset)) useSalesMention(io, terminal, 'gate_line', now, note.reset);
    } catch {
      // Never in the way of the line.
    }
  }
  return line;
}

// ---------------------------------------------------------------- 0.5.0: "Claude is back" free once, the Pro mention

/** Pro mentions ClaudeKit brings up by itself: one a week, shared by every place that may say one. */
const SALES_EVERY_MS = 7 * 86_400_000;

/** The free "Claude is back" (B3) and the daily line (B2) wait until the day after setup. */
export function onSetupDay(terminal, now) {
  const created = Date.parse(terminal?.created ?? '');
  const day = terminal?.setupDay ?? (Number.isFinite(created) ? localDay(created) : null);
  return day === localDay(now);
}

function sameMention(terminal, by, r) {
  const note = terminal?.salesNote;
  return Boolean(note && note.by === by && sameWindow(note.r, r) && Date.parse(note.at) > 0);
}

/** Whether a pushed Pro mention may be shown now: alerts on (quiet stops them), none in the last 7 days. */
export function salesMentionOpen(terminal, now) {
  if (alertMode(terminal) !== 'on') return false;
  const at = Date.parse(terminal?.salesNote?.at ?? '');
  return !(Number.isFinite(at) && now - at < SALES_EVERY_MS);
}

function useSalesMention(io, terminal, by, now, r = null) {
  terminal.salesNote = { at: new Date(now).toISOString(), by, ...(Number.isFinite(r) ? { r } : {}) };
  saveTerminal(terminal, io.env);
}

/**
 * What the status line says after "back …" at a limit: an armed alert ("alert on (free once)" for the
 * free one, "alert on"), or, once the free one is used, how to get it (once a week, alerts on).
 * @returns {{ text: string, gate?: boolean, reset?: number } | null}
 */
function limitNoteFor(io, terminal, reading, pro, now) {
  try {
    const stopped = [[reading.h, reading.hr], [reading.w, reading.wr]].filter(([used, reset]) => used >= 100 && reset > now);
    if (stopped.length === 0) return null;
    const armed = readAlert(io.env);
    if (armed && armed.at > now) {
      if (!armed.free) return { text: 'alert on' };
      return alertMode(terminal) === 'off' ? null : { text: pro ? 'alert on' : 'alert on (free once)' };
    }
    if (pro || !terminal.freeBack) return null;
    const reset = Math.max(...stopped.map(([, r]) => r));
    if (!salesMentionOpen(terminal, now) && !(alertMode(terminal) === 'on' && sameMention(terminal, 'gate_line', reset))) return null;
    return { text: `alert: ${io.self.say} pro`, gate: true, reset };
  } catch {
    return null;
  }
}

/**
 * What "Claude is back" says when it fires. A free one (B3): nothing with alerts off (and it's free
 * again for later); the Pro clause only while the week's one Pro mention is open.
 */
function backText(io, alert) {
  if (!alert?.free) return { title: BACK_TITLE, message: BACK_TEXT };
  try {
    const now = io.now();
    const terminal = loadTerminal(io.env, now);
    if (alertMode(terminal) === 'off') {
      delete terminal.freeBack;
      saveTerminal(terminal, io.env);
      return null;
    }
    const pitch = salesMentionOpen(terminal, now) && !proStatus(io.env, terminal, now).pro;
    if (pitch) useSalesMention(io, terminal, 'free_once', now);
    track(io.env, terminal, 'alert', 'fired_free_once', now);
    return { title: BACK_TITLE, message: pitch ? `${BACK_TEXT} This one's free; ClaudeKit Pro sends it every time.` : BACK_TEXT };
  } catch {
    return { title: BACK_TITLE, message: BACK_TEXT };
  }
}

/**
 * A usage limit stopped Claude for a free user (StopFailure). The first time after the setup day, with
 * alerts not off and a known reset: the free "Claude is back". After that: the gate, said once a week
 * by the status line or the next usage or where that day.
 */
function freeLimitMoment(io, state, latest, now) {
  const back = backTime(latest, now, { limitHit: true });
  const armed = readAlert(io.env);
  if (armed?.free && armed.at > now) return; // the same limit, still waiting
  if (!state.freeBack) {
    if (alertMode(state) === 'off' || onSetupDay(state, now) || !back) {
      track(io.env, state, 'pro_gate', 'notify_auto', now);
      return;
    }
    armAlert(io.env, { ...back, free: true }, { now, startWaiter: io.startWaiter ?? (() => {}) });
    state.freeBack = { at: new Date(now).toISOString() };
    saveTerminal(state, io.env);
    track(io.env, state, 'alert', 'armed_free_once', now);
    return;
  }
  state.limitGate = { at: new Date(now).toISOString(), back: back?.at ?? null };
  saveTerminal(state, io.env);
  track(io.env, state, 'pro_gate', 'notify_after_free', now);
}

/** The gate in usage or where: a limit stopped Claude today, the free one is used, the week's mention is open. */
function limitGateLine(io, now) {
  try {
    const state = io.state;
    if (!state?.freeBack || !state.limitGate) return '';
    if (localDay(Date.parse(state.limitGate.at)) !== localDay(now)) return '';
    if (proStatus(io.env, state, now).pro || !salesMentionOpen(state, now)) return '';
    useSalesMention(io, state, 'gate_usage', now);
    const back = Number.isFinite(state.limitGate.back) ? ` (${io.formatters.formatTime(new Date(state.limitGate.back))})` : '';
    return `A limit stopped Claude today. ClaudeKit Pro would have told you when Claude was back${back}, even with the terminal closed: ${io.self.say} pro`;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- 0.5.0: the "since yesterday" line

/**
 * The SessionStart hook: at the first Claude Code session of a day (not the setup day or the day the
 * hook came), one line for you: yesterday's share of the week, the % used and where it's heading, and
 * the chats Claude Code is about to delete. Alerts quiet or off: nothing. No network; silent on any error.
 */
async function sinceFromHook(io) {
  try {
    const input = JSON.parse((await io.readStdin()) || '{}');
    if (!existsSync(installedPath(io.env))) return 0;
    // A cleared or compacted chat is the same session; scripts (claude -p) and the SDK have nobody to tell.
    if (typeof input?.source === 'string' && !['startup', 'resume'].includes(input.source)) return 0;
    if (!attendedEntrypoint(io.env.CLAUDE_CODE_ENTRYPOINT)) return 0;
    const now = io.now();
    const terminal = loadTerminal(io.env, now);
    if (alertMode(terminal) !== 'on') return 0;
    const today = localDay(now);
    if (terminal.sinceDay === today || terminal.dailyFrom === today || onSetupDay(terminal, now)) return 0;
    const state = loadState(io.env);
    const cur = state.readings.filter((r) => Number.isFinite(r.w) && Number.isFinite(r.wr)).sort((a, b) => a.t - b.t).at(-1);
    if (!cur || !(cur.wr > now)) return 0;
    const pro = proStatus(io.env, terminal, now).pro;
    const f = io.formatters;
    const yesterday = yesterdayMove(state.readings, now, f.dayKey);
    // The first line a terminal ever shows says how to turn it off (people who got it by an update never saw setup).
    const first = !terminal.noticeShown?.since;
    const lines = [`${sinceYesterdayLine({ cur, yesterday, forecast: weeklyForecastFor(cur, now, pro), now, f })}${first ? ` (off: ${io.self.say} alerts quiet)` : ''}`];
    // Chats about to go: the status line's count if it's under an hour old, else counted now (Claude Code
    // sweeps old chats when a session starts, so a day-old count could name chats already gone).
    const cached = terminal.expiring;
    let count = cached && now - Date.parse(cached.at) < 3_600_000 ? cached.count : null;
    if (count === null) {
      count = expiringChats(io.env, now).count;
      terminal.expiring = { at: new Date(now).toISOString(), count };
    }
    let pitched = false;
    if (count > 0) {
      let text = deletionSentence(count);
      if (pro) text += ` Back them up: ${io.self.say} backup`;
      else if (salesMentionOpen(terminal, now)) {
        text += ` ClaudeKit Pro backs them up: ${io.self.say} pro`;
        pitched = true;
      }
      lines.push(text);
      // Said here today: the status line's own deletion note stays away (one line a day).
      terminal.expiryNote = { day: new Date(now).toISOString().slice(0, 10), from: new Date(now - 3_600_000).toISOString() };
    }
    terminal.sinceDay = today;
    if (first) terminal.noticeShown = { ...(terminal.noticeShown ?? {}), since: true };
    if (pitched) terminal.salesNote = { at: new Date(now).toISOString(), by: 'backup' };
    saveTerminal(terminal, io.env);
    track(io.env, terminal, 'notice', 'since_yesterday', now);
    if (pitched) track(io.env, terminal, 'notice', 'since_yesterday_backup_pro', now);
    io.out(JSON.stringify({ systemMessage: lines.join('\n') }));
  } catch {
    // Never in Claude Code's way.
  }
  return 0;
}

/** --line <preset> on the status line command wins; else `claudekit-terminal line`'s choice (0.4). */
function linePreset(argv, terminal) {
  const i = argv.findIndex((a) => a === '--line' || a.startsWith('--line='));
  if (i >= 0) return readPreset(argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1]);
  return readPreset(terminal?.line);
}

/**
 * The columns the line may use: Claude Code passes the terminal's width as COLUMNS. A little is kept
 * back for its own margin. Unknown: null, and nothing is dropped.
 */
export function paneWidth(env) {
  const columns = Number.parseInt(env?.COLUMNS ?? '', 10);
  return Number.isFinite(columns) && columns >= 20 ? columns - 3 : null;
}

/** 0.4: 70% and 90% desktop alerts, from this reading. Once per level per window; quiet mode keeps them. */
function limitAlertsFromLine(io, terminal, reading, readings, pro, handoff, now) {
  try {
    if (alertMode(terminal) === 'off') return;
    const { due, sent, changed } = dueLimitAlerts(reading, terminal.limitAlerts, now);
    if (!changed) return;
    terminal.limitAlerts = sent;
    saveTerminal(terminal, io.env);
    for (const alert of due) {
      const five = alert.key === '5h';
      const text = limitAlertText(alert, {
        f: io.formatters,
        runsOutAt: five ? forecast(readings, reading, 'h')?.runsOutAt ?? null : null,
        repliesLeft: five && pro ? repliesLeft(readings, reading) : null,
        handoff,
      });
      (io.quietNotify ?? io.notify)(text.title, text.message);
      track(io.env, terminal, 'alert', `limit_${alert.level}`, now);
    }
  } catch {
    // Never in the way of the line.
  }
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
      // 0.4: whether alerts were turned down (are they too noisy?) and the layout, when not the defaults.
      const mode = alertMode(terminal);
      if (mode !== 'on') track(io.env, terminal, 'signal', `alerts_${mode}`, now);
      const preset = readPreset(terminal.line);
      if (preset !== DEFAULT_PRESET) track(io.env, terminal, 'signal', `line_${preset}`, now);
    }
    io.flushInBackground?.();
  } catch {
    // Never in the way of the line.
  }
}

// ---------------------------------------------------------------- setup / remove

const SAMPLE_LINE = 'Opus 5.5 · ctx 45% │ 5h 62% +3% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM · ~13%/day';

// ---------------------------------------------------------------- 0.4.2: setup runs the status line once

/** Setup's last line once ClaudeKit's status line is in place. */
export const SETUP_LAST_LINE = 'Open Claude Code and send one message: on Claude Pro, Max or Ultra, your limits appear at the bottom.';
/** Said instead of "ClaudeKit is set up." when the status line didn't run here. */
export const LINE_CHECK_FAILED = "ClaudeKit is installed, but its status line didn't run on this computer, so Claude Code can't show ClaudeKit's line yet.";

/**
 * A folder as people read it: ~/.claudekit on macOS and Linux, the real path on Windows (C:\Users\you\.claudekit),
 * where ~ means nothing to most people.
 */
export function shownDir(path, env = process.env, platform = process.platform) {
  if (platform === 'win32') return path;
  const base = home(env);
  return base && (path === base || path.startsWith(`${base}/`)) ? `~${path.slice(base.length)}` : path;
}

/** The one line to fix a status line that didn't run, by kind. */
export function lineCheckFix(kind, say, { env = process.env, platform = process.platform } = {}) {
  const kit = shownDir(kitDir(env), env, platform);
  if (kind === 'node') return `Claude Code starts it with Node.js, and "node" didn't start here. Check that node --version works in a new terminal window, then run: ${say} setup`;
  if (kind === 'timeout') return `It took more than ${LINE_CHECK_TIMEOUT_MS / 1000} seconds to start. Run ${say} setup again; if it's still slow, your antivirus may be scanning ${kit}.`;
  if (kind === 'perm') return `It wasn't allowed to run (no permission). Check that you own ${kit}, then run: ${say} setup`;
  return `Run ${say} setup again. If your limits still don't show, tell us: ${SETUP_HELP.replace(/^Still stuck\? /, '')}`;
}

/** The status line printed this first in check mode (CLAUDEKIT_LINE_CHECK=1), so setup knows it was ours that ran. */
export const LINE_CHECK_MARK = 'claudekit-line-ok';
const LINE_CHECK_TIMEOUT_MS = 15_000;
// setup_error kinds, through setupErrorKind.
const LINE_KIND_CODES = { perm: 'EACCES', node: 'CK_NODE', timeout: 'ETIMEDOUT', other: null };

/** What Claude Code sends a status line, with made-up numbers and nothing from this computer. */
export function lineCheckInput(now) {
  return {
    session_id: 'claudekit-line-check',
    model: { id: 'claude-opus-5-5', display_name: 'Opus' },
    context_window: { used_percentage: 10 },
    rate_limits: {
      five_hour: { used_percentage: 10, resets_at: Math.round((now + 3_600_000) / 1000) },
      seven_day: { used_percentage: 10, resets_at: Math.round((now + 3 * 86_400_000) / 1000) },
    },
  };
}

/**
 * Check mode (bin, CLAUDEKIT_LINE_CHECK=1): the line from this input, after the mark, with nothing read
 * or written: no readings saved, no counts, no alerts, someone's own chained line not run. Loading
 * this file at all proves every part of ClaudeKit loads on this Node.
 */
export function lineCheckOutput(raw, now = Date.now()) {
  const data = parseInput(raw);
  if (!data) throw Object.assign(new Error('The status line got no input.'), { code: 'CK_LINE_INPUT' });
  const f = makeFormatters();
  const line = formatStatusLine(data, { now, color: false, insights: null, preset: DEFAULT_PRESET, width: null, formatTime: f.formatTime, formatWeekday: f.formatWeekday, formatHour: f.formatHour });
  return `${LINE_CHECK_MARK} ${line}`;
}

/** How a status-line run failed, from what the shell said: node not found, no permission, or other. */
export function lineFailKind(result) {
  const text = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`;
  // 127: sh and bash's "command not found"; 9009: cmd.exe's.
  if (result?.status === 127 || result?.status === 9009 || /is not recognized as an internal or external command|node: (command )?not found|command not found: node/i.test(text)) return 'node';
  if (/EACCES|EPERM|Permission denied|Access is denied/i.test(text)) return 'perm';
  return 'other';
}

/**
 * Run the status-line command exactly as settings.json has it, through a shell as Claude Code does,
 * with made-up input and CLAUDEKIT_LINE_CHECK=1 (so nothing is saved or counted).
 * @returns {{ ok: true } | { ok: false, kind: 'node'|'perm'|'timeout'|'other' }}
 */
export function checkStatusLine(command, { env = process.env, now = Date.now(), exec = spawnSync } = {}) {
  let result;
  try {
    result = exec(command, {
      input: JSON.stringify(lineCheckInput(now)),
      encoding: 'utf8',
      shell: true,
      timeout: LINE_CHECK_TIMEOUT_MS,
      windowsHide: true,
      env: { ...env, CLAUDEKIT_LINE_CHECK: '1' },
    });
  } catch (error) {
    return { ok: false, kind: error?.code === 'ETIMEDOUT' ? 'timeout' : setupErrorKind(error) === 'perm' ? 'perm' : 'other' };
  }
  if (result?.error?.code === 'ETIMEDOUT') return { ok: false, kind: 'timeout' };
  // A run that ended with an exit code is read by it, even with an error beside it: on Node 18 a command that exits
  // before reading its input (the shell's "not found") also reports EPIPE for that input.
  if (result?.error && typeof result.status !== 'number') return { ok: false, kind: setupErrorKind(result.error) === 'perm' ? 'perm' : 'other' };
  if (result?.status === 0 && String(result.stdout ?? '').includes(LINE_CHECK_MARK)) return { ok: true };
  return { ok: false, kind: lineFailKind(result) };
}

/**
 * The status line notes that it has run, whether it has seen a reply (a prompt id, or a cost), and whether it has
 * seen limits. Claude Code runs the line as soon as it opens, before any reply, and passes limits only after one
 * (and only on Claude Pro, Max and Ultra), so "no limits" means something only after a reply. Saved on a change only.
 */
export function noteLineSeen(io, terminal, data, now) {
  try {
    const limits = Boolean(data?.rate_limits && typeof data.rate_limits === 'object');
    const reply = limits || Boolean(data?.prompt_id) || Number(data?.cost?.total_cost_usd) > 0;
    const seen = terminal.lineSeen;
    if (seen && (seen.limits || !limits) && (seen.reply || !reply)) return;
    terminal.lineSeen = { at: seen?.at ?? new Date(now).toISOString(), reply: Boolean(seen?.reply || reply), limits: Boolean(seen?.limits || limits) };
    saveTerminal(terminal, io.env);
  } catch {
    // Never in the way of the line.
  }
}

/** The first command after setup, when the status line has no reading yet. */
export const LINE_MISSING = (say) => `ClaudeKit's status line hasn't run yet: send one message in Claude Code (restart it if it was open during setup). Still nothing at the bottom? Run: ${say} setup`;
export const LINE_API = "Claude Code passes limits only on Claude Pro, Max and Ultra, so with an API key or a Team or Enterprise seat you'll see the model and context, not limits.";

/**
 * 0.4 (Marketing's copy, Dec 10): "Your Claude week so far", right after setup, from this computer:
 * the limits ClaudeKit already knows (from an earlier setup or the browser extension's machine… only
 * the readings in ~/.claudekit), and the chats Claude Code keeps here. A number we don't have is
 * never printed: with no readings, only the chats line.
 */
export function firstReport(io, say) {
  try {
    const now = io.now();
    const f = io.formatters;
    const lines = [];
    const cur = latestReading(loadState(io.env));
    if (cur) {
      if (Number.isFinite(cur.h) && cur.hr > now) lines.push(`  ${'5-hour'.padEnd(8)}${Math.round(cur.h)}%  resets ${f.formatTime(new Date(cur.hr))}`);
      if (Number.isFinite(cur.w) && cur.wr > now) {
        const days = (cur.wr - now) / 86_400_000;
        const perDay = cur.w < 100 && days >= 1 ? ` · about ${formatShare((100 - cur.w) / days)} a day` : '';
        lines.push(`  ${'week'.padEnd(8)}${Math.round(cur.w)}%  resets ${f.formatWeekday(new Date(cur.wr))} ${f.formatTime(new Date(cur.wr))}${perDay}`);
      }
    }
    const limits = lines.length > 0;
    const files = listSessions(io.env);
    if (files.length > 0) {
      const expiring = expiringChats(io.env, now).count;
      const due = expiring > 0 ? ` · Claude Code deletes ${expiring} within 3 days (not backed up)` : '';
      // Under "On this computer:" the line doesn't say it again (Marketing, Dec 10).
      lines.push(`  ${'chats'.padEnd(8)}${files.length}${limits ? ' on this computer' : ''}${due}`);
    }
    if (lines.length === 0) return [];
    return [limits ? 'Your Claude week so far (from this computer):' : 'On this computer:', ...lines, ''];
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
    // Keep the hooks people have: an update never adds alerts they didn't set up (0.4).
    const { settings } = readSettings(io.env);
    // 0.5.0: the daily line comes with the update only for people whose alerts are on (they set up the
    // 0.4 alerts and never turned them down); it shows from the next day.
    const terminal = loadTerminal(io.env, io.now());
    const result = setup(io.env, {
      run: appCommand(io.env), say: installed.say || `npx ${PACKAGE}`, packs, app: true,
      alert: hasOurHook(settings, 'StopFailure'), finished: hasOurHook(settings, 'Stop'),
      daily: hasOurHook(settings, DAILY_HOOK_EVENT) || (DAILY_ON_UPDATE && !pluginEnabled(io.env) && hasOurHook(settings, 'Stop') && alertMode(terminal) === 'on'),
    });
    if (result.dailyAdded) {
      terminal.dailyFrom = localDay(io.now());
      saveTerminal(terminal, io.env);
    }
  } catch {
    // The old copy keeps working; tomorrow's check tries again.
  }
  return 0;
}

/** 0.5.0: whether a self-update adds the daily line's hook (see refreshApp). One switch to turn that off. */
export const DAILY_ON_UPDATE = true;

/** "Node 18+ needed": checked before anything is written. */
function checkNode(version = process.versions.node) {
  const major = Number.parseInt(String(version), 10);
  if (Number.isFinite(major) && major < 18) {
    throw Object.assign(new Error(`ClaudeKit needs Node.js 18 or newer, and this is ${version}. Update Node (nodejs.org), then run setup again.`), { code: 'CK_NODE', step: 'copy' });
  }
}

/** The one line that says how to fix a setup error (Sales F4). */
function setupFixLine(error, say, env = process.env) {
  const kind = setupErrorKind(error);
  if (kind === 'perm') return `ClaudeKit couldn't write a file it needs (${error.code}: no permission). Check that you own ${shownDir(claudeDir(env), env)} and ${shownDir(kitDir(env), env)}, then run: ${say} setup`;
  return error?.message ?? String(error);
}

const SETUP_HELP = 'Still stuck? https://github.com/avishshah11/claudekit-terminal/issues';
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * A Pro key or a team code, put to use without printing anything (setup --key and activate share it).
 * @returns {Promise<{ ok: true, kind: 'trial'|'paid'|'team', exp: string } | { ok: false, reason: string, expired?: boolean, exp?: string }>}
 */
async function useKey(token, io) {
  const state = io.state ?? loadTerminal(io.env, io.now());
  if (teamCode(token)) {
    const installId = ensureInstallId(io, state);
    const redeemed = await redeemTeamCode(io.env, io.fetch, installId, token);
    if (!redeemed.ok) return { ok: false, reason: String(redeemed.error ?? 'the team code was refused').replace(/\.$/, '') };
    const fetched = await fetchKeyFor(io.env, io.fetch, installId);
    const checked = fetched ? checkKey(fetched, io.now()) : null;
    if (!checked?.ok) return { ok: false, reason: 'your team code is saved, but the key didn\'t arrive; try again in a minute', team: true };
    saveKey(fetched, io.env);
    track(io.env, state, 'key_activated', 'team', io.now());
    return { ok: true, kind: 'team', exp: checked.payload.exp };
  }
  const checked = checkKey(token, io.now());
  if (!checked.ok && checked.reason !== 'expired') return { ok: false, reason: "it isn't a ClaudeKit Pro key" };
  if (!checked.ok) return { ok: false, reason: `it ended on ${fmtDay(checked.payload.exp)}`, expired: true, exp: checked.payload.exp };
  saveKey(token, io.env);
  track(io.env, state, 'key_activated', checked.payload.trial ? 'trial' : 'paid', io.now());
  // A key pasted from the popup: this terminal is linked to the browser extension.
  track(io.env, state, 'signal', 'linked_extension', io.now());
  return { ok: true, kind: checked.payload.trial ? 'trial' : 'paid', exp: checked.payload.exp };
}

/** Setup, as people run it. Every error is shown with one line to fix it, and counted as `setup_error: <step>_<kind>`. */
async function setupCommand(argv, io) {
  const { flags } = parseArgs(argv, ['packs', 'command', 'key', 'ref']);
  const state = io.state ?? loadTerminal(io.env, io.now());
  // 0.4: where setup was started from, one allow-listed word (Sales T2). Counted once per value.
  const ref = readRef(flags.ref);
  if (ref && state.ref !== ref) {
    track(io.env, state, 'ref', ref, io.now());
    state.ref = ref;
    saveTerminal(state, io.env);
  }
  if (flags.key === true || (typeof flags.key === 'string' && !flags.key.trim())) {
    throw new Error(`Paste your key after --key: ${io.self.say} setup --key <key>. Copy it from the ClaudeKit popup (Use Pro in your terminal).`);
  }
  const key = typeof flags.key === 'string' ? flags.key.trim() : null;
  try {
    // 0.4 (Sales F1): already set up, `setup --key` just turns Pro on.
    if (key && existsSync(installedPath(io.env)) && isOurCommand(inStep('settings', () => readSettings(io.env)).settings.statusLine?.command)) {
      const used = await useKey(key, io);
      io.out(used.ok
        ? 'ClaudeKit was already set up. Pro is on now.'
        : `ClaudeKit was already set up, but that key didn't work (${used.reason}). Copy it again from the ClaudeKit popup (Use Pro in your terminal), then run: ${io.self.say} activate <key>`);
      if (!used.ok) track(io.env, state, 'setup_error', 'key_other', io.now());
      return used.ok ? 0 : 1;
    }
    return await setupSteps(flags, key, io, state);
  } catch (error) {
    track(io.env, state, 'setup_error', setupErrorDetail(error?.step, error), io.now());
    io.err(`${setupFixLine(error, io.self.say, io.env)}\n${SETUP_HELP}`);
    return 1;
  }
}

async function setupSteps(flags, key, io, state) {
  checkNode();
  const packs = flags['no-packs'] ? [] : typeof flags.packs === 'string' ? flags.packs.split(',').map((s) => s.trim()).filter(Boolean) : ['developers'];
  for (const id of packs) if (!PACK_IDS.includes(id)) throw new Error(`No pack called "${id}". Packs: ${PACK_IDS.join(', ')}`);
  // Through npx (0.3.3), or the plugin (0.4): its own copy in ~/.claudekit/app, so the status line
  // starts fast with no global install, and keeps itself up to date.
  const useApp = typeof flags.command !== 'string' && (flags.app === true || io.self.run.startsWith('npx') || runningFromApp(io.env));
  if (useApp) inStep('copy', () => (io.installApp ?? installApp)(io.env));
  const self = typeof flags.command === 'string'
    ? { run: flags.command, say: flags.command }
    : useApp ? { run: appCommand(io.env), say: io.self.say } : io.self;
  // 0.3.4: someone with their own status line is asked to keep it and get ClaudeKit's below it,
  // instead of needing --force (--chain says yes without asking).
  let chain = flags.chain === true;
  if (!chain && flags.force !== true) {
    const existing = inStep('settings', () => readSettings(io.env)).settings.statusLine;
    if (existing && typeof existing === 'object' && !isOurCommand(existing.command)) {
      // 0.4.2: with no terminal to ask in (a script, or Claude running it for you), and with no answer
      // (Ctrl+D), the default is the same as pressing Enter: keep yours, add ClaudeKit's below it.
      const answer = io.ask ? await io.ask(`You already have a status line (${oneLine(existing.command ?? '', 50)}). Keep yours and add ClaudeKit's below it? [Y/n] `) : null;
      chain = !/^n/i.test(answer ?? '');
    }
  }
  let status = proStatus(io.env, state, io.now());
  // 0.3.4: Pro (backup is Pro) is asked once whether to back up after every session, so Claude
  // Code's 30-day cleanup can't delete chats; --auto-backup says yes without asking.
  let autoBackupOn = flags['auto-backup'] === true;
  if (!autoBackupOn && status.pro && io.ask && !hasOurHook(inStep('settings', () => readSettings(io.env)).settings)) {
    const answer = await io.ask('Back up your chats after every session, so Claude Code\'s cleanup can\'t delete them (~/claudekit-backup)? [Y/n] ');
    // No answer (Ctrl+D): off, as when nobody can answer.
    autoBackupOn = answer !== null && !/^n/i.test(answer);
  }
  const alertsOn = flags['no-alert'] !== true;
  const result = setup(io.env, {
    run: self.run, say: self.say, force: flags.force === true, packs, autoBackup: autoBackupOn, app: useApp, chain,
    // 0.5.0: the daily line comes with npx setups, not the Claude Code plugin's.
    alert: alertsOn, daily: alertsOn && readRef(flags.ref) !== 'plugin',
  });
  if (!alertsOn) {
    state.alerts = 'off';
    state.alertsOffBy = 'setup';
    saveTerminal(state, io.env);
  } else if (state.alerts === 'off' && state.alertsOffBy === 'setup') {
    // Turned off by an earlier `setup --no-alert`: this setup asked for them. (`alerts off` stays off.)
    state.alerts = 'on';
    delete state.alertsOffBy;
    saveTerminal(state, io.env);
  }
  // 0.4 (Sales F1): one command from the extension: setup, then the key.
  const used = key ? await useKey(key, io) : null;
  if (used?.ok) status = proStatus(io.env, state, io.now());
  // 0.5.0: the day this terminal was first set up (the free "Claude is back" and the daily line wait a
  // day), and the day the daily line's hook came (it shows from the next day).
  let marked = false;
  if (!state.setupDay) {
    state.setupDay = localDay(io.now());
    marked = true;
  }
  if (result.dailyAdded) {
    state.dailyFrom = localDay(io.now());
    marked = true;
  }
  if (marked) saveTerminal(state, io.env);

  const say = self.say;
  // 0.4.2: setup runs the status line it just wrote, the way Claude Code will, before it says it's set up.
  const ours = !result.statusLine.kept;
  const lineCheck = ours ? (io.checkLine ?? checkStatusLine)(result.statusLine.command, { env: io.env, now: io.now() }) : null;
  const lineOk = !lineCheck || lineCheck.ok;
  if (ours && lineOk) {
    // The first command after setup says so if the line still has no reading.
    state.lineNotice = 'due';
    saveTerminal(state, io.env);
  }
  const lines = lineOk ? ['ClaudeKit is set up.', ''] : [LINE_CHECK_FAILED, lineCheckFix(lineCheck.kind, say, { env: io.env }), ''];
  if (result.statusLine.kept) {
    lines.push(`  • Status line: you already have one (${oneLine(result.statusLine.kept.command ?? '', 60)}), so it was kept.`);
    lines.push(`    To show ClaudeKit's below yours: ${say} setup --chain. To replace yours: --force (remove puts it back).`);
  } else if (result.statusLine.chained) {
    lines.push('  ✓ Status line in Claude Code, below yours (yours stays as it is; remove puts it back alone)');
  } else {
    lines.push(`  ✓ Status line in Claude Code${useApp ? '' : `: ${result.statusLine.command}`} (it fits your window; other layouts: ${say} line)`);
    if (result.replaced) lines.push(`    Replaced your old status line; "${say} remove" puts it back.`);
  }
  if (result.backupSaved) lines.push(`    Your old settings are saved as ${result.settingsPath}.claudekit-backup`);
  const core = result.written.filter((n) => ['ck-handoff', 'ck-optimize', 'ck-pin', 'ck-recall'].includes(n));
  lines.push(`  ✓ ${result.written.length} commands in Claude Code: ${core.map((n) => `/${n}`).join(', ')}, plus ${result.written.length - core.length} prompts (type /ck- to see them)`);
  if (result.skipped.length > 0) lines.push(`    Kept ${result.skipped.length} of your own: ${result.skipped.map((n) => `/${n}`).join(', ')}`);
  if (result.finished) {
    lines.push(alertMode(state) === 'off'
      ? `  • Desktop alerts are off (on again: ${say} alerts on)`
      : `  ✓ Desktop alerts when Claude finishes or needs you, and at 70% and 90% of a limit (fewer: ${say} alerts quiet)`);
  }
  if (result.alert) {
    lines.push(status.pro
      ? '  ✓ "Claude is back": a notification when your limit resets, even after you\'ve left the terminal'
      : `  • "Claude is back" notification after you've left the terminal: free the first time a limit stops Claude, then ClaudeKit Pro (${say} pro)`);
  }
  // 0.5.0: the daily line, when this setup added its hook and alerts are on.
  if (result.dailyAdded && alertMode(state) === 'on') {
    lines.push(`  ✓ From tomorrow, one line at your first Claude Code session of the day: yesterday's share of your week and where it's heading (on Claude Pro, Max or Ultra; off: ${say} alerts quiet)`);
  }
  if (useApp) lines.push('  ✓ Updates itself once a day (off: CLAUDEKIT_NO_UPDATE=1)');
  lines.push(`  ${result.autoBackup ? '✓ Backs up your chats after every session' : `• Chat backup after every session is off (turn on: ${say} backup --auto)`}`);
  lines.push('');
  lines.push(...firstReport(io, say));
  if (used) {
    lines.push(used.ok
      ? 'Pro is on in this terminal: the same licence as your ClaudeKit browser extension.'
      : `Setup finished, but that key didn't work (${used.reason}). Copy it again from the ClaudeKit popup (Use Pro in your terminal), then run: ${say} activate <key>`);
    lines.push('');
  }
  lines.push(`Next: ${say} usage · ${say} search <words> · ${say} docs`);
  lines.push(`Undo it all: ${say} remove`);
  if (!used?.ok) {
    lines.push(status.via === 'key'
      ? `ClaudeKit Pro is on until ${fmtDay(status.exp)}.`
      : status.via === 'grandfather'
        ? 'Pro features stay free for you until Jan 31, 2027.'
        : `Free: the status line, alerts, usage, week, the last 7 days of search and export, prompts, tokens, pins. Pro (early forecast, replies left, "Claude is back", all-time search, backup, fork): ${say} pro`);
  }
  // 0.4.2: the last line says what to do next, when ClaudeKit's line is in place.
  if (ours && lineOk) lines.push('', SETUP_LAST_LINE);
  io.out(lines.join('\n'));
  if (!result.statusLine.kept) track(io.env, state, 'setup_step', 'settings', io.now());
  if (result.written.length) track(io.env, state, 'setup_step', 'commands', io.now());
  if (result.autoBackup) track(io.env, state, 'setup_step', 'hook', io.now());
  if (result.statusLine.chained) track(io.env, state, 'setup_step', 'chain', io.now());
  if (result.alert) track(io.env, state, 'setup_step', 'alert', io.now());
  if (result.finished) track(io.env, state, 'setup_step', 'finished', io.now());
  if (used && !used.ok) track(io.env, state, 'setup_error', 'key_other', io.now());
  if (!lineOk) {
    track(io.env, state, 'setup_error', setupErrorDetail('statusline', { code: LINE_KIND_CODES[lineCheck.kind] }), io.now());
    return 1;
  }
  track(io.env, state, 'setup', result.statusLine.kept ? 'kept_statusline' : 'done', io.now());
  return 0;
}

/**
 * 0.4 (Sales F4, Marketing's copy; the owner's yes on the prompt text): an optional one-word
 * reason, asked at a terminal when usage counts are on. Enter skips it.
 */
async function askRemoveReason(io, state, flags) {
  if (typeof flags.reason === 'string') return readRemoveReason(flags.reason);
  if (!io.ask || !telemetryAllowed(io.env, state)) return null;
  const answer = await io.ask("Why are you removing ClaudeKit? (optional, press Enter to skip)\n  1  too noisy   2  something didn't work   3  don't need it   4  other\n> ");
  return readRemoveReason(answer);
}

async function removeCommand(argv, io) {
  const { flags } = parseArgs(argv, ['reason']);
  const state = io.state ?? loadTerminal(io.env, io.now());
  const reason = await askRemoveReason(io, state, flags);
  // --all deletes ~/.claudekit, this terminal's id and queued counts with it: the reason (if any)
  // and the remove are sent now, straight from memory, and nothing more after.
  if (flags.all) {
    io.skipTracking = true;
    const at = io.now();
    await sendNow(io.env, state, VERSION, io.fetch, [{ e: 'remove', d: 'all', at }, ...(reason ? [{ e: 'remove_reason', d: reason, at }] : [])], 1500);
  }
  const result = remove(io.env, { all: flags.all === true });
  const lines = ['ClaudeKit for the terminal is removed.'];
  if (result.settingsError) lines.push(`  • Settings not changed: ${result.settingsError}`);
  else lines.push(result.settingsChanged ? `  ✓ Status line${result.restored ? ' put back to yours' : ' removed'}, ClaudeKit's hooks (alerts, backup, "Claude is back") off` : '  • Nothing of ClaudeKit in your Claude Code settings');
  lines.push(`  ✓ ${result.removed.length} /ck- commands removed`);
  lines.push(result.deletedData ? '  ✓ ~/.claudekit deleted (usage numbers, pins, briefs, references)' : '  • Kept ~/.claudekit (usage numbers, pins, briefs). Delete it too: remove --all');
  lines.push(`  • Chat backups, if any, stay in ${defaultBackupDir(io.env)}`);
  if (pluginEnabled(io.env)) lines.push('  • The ClaudeKit plugin is still installed in Claude Code. It won\'t set ClaudeKit up again; remove it too with: /plugin uninstall claudekit');
  if (reason) lines.push('Thanks for saying why.');
  io.out(lines.join('\n'));
  if (!flags.all) {
    track(io.env, state, 'remove', 'done', io.now());
    if (reason) track(io.env, state, 'remove_reason', reason, io.now());
  }
  return 0;
}

/** Whether Claude Code has the ClaudeKit plugin turned on (settings.json's enabledPlugins). Read only. */
function pluginEnabled(env) {
  try {
    const enabled = readSettings(env).settings.enabledPlugins;
    return Boolean(enabled && typeof enabled === 'object' && Object.entries(enabled).some(([id, on]) => on && /^claudekit@/.test(id)));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- limits

function noUsage(io) {
  io.out(`No usage numbers yet. They come from Claude Code's status line: run "${io.self.say} setup", then send a message in Claude Code (Claude Pro, Max or Ultra plan).`);
  return 0;
}

async function usageCommand(_argv, io) {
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
  const pro = (await currentPro(io, io.state ?? loadTerminal(io.env, now))).pro;
  // What Pro would add right now: the run-out time between 20% and 70%, and replies left.
  let withheld = null;
  if (!pro && cur.h !== null && cur.h < 100) {
    const early = shownPercent(cur.h) >= PRO_FORECAST_FROM && shownPercent(cur.h) < FREE_FORECAST_FROM && Number.isFinite(forecast(state.readings, cur, 'h')?.runsOutAt);
    const replies = shownPercent(cur.h) >= 50 && Number.isFinite(repliesLeft(state.readings, cur));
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
    else if (Number.isFinite(fc?.atReset)) bits.push(`At this pace: ~${fc.atReset}% at the reset`);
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
  const gate = limitGateLine(io, now);
  if (gate) lines.push('', gate);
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

/** 0.5.0 (B1): where your week went: by day, today, the chats that used the most (Pro: all of it). */
async function whereCommand(_argv, io) {
  const now = io.now();
  const state = loadState(io.env);
  const cur = state.readings.filter((r) => Number.isFinite(r.w) && Number.isFinite(r.wr)).sort((a, b) => a.t - b.t).at(-1);
  if (!cur || !(cur.wr > now)) {
    io.out(WHERE_NOTHING);
    return 0;
  }
  const pro = await hasPro(io);
  const f = io.formatters;
  const moves = weekMoves(state.readings, cur, now, f.dayKey);
  // This week's chat files: titles and folders for the chats shown. Tokens by kind only when some of
  // them are claude -p runs (the end of each file says where Claude Code ran), since that reads every file.
  const since = windowStart(cur);
  const wanted = new Set((pro ? moves.chats : moves.chats.slice(0, 3)).map((c) => c.s));
  const info = new Map();
  const tokens = { interactive: 0, claudeP: 0 };
  const files = listSessions(io.env).filter((file) => file.mtimeMs >= since);
  const scripted = files.some((file) => lastEntrypoint(file.path) === 'sdk-cli');
  for (const file of files) {
    const s = shortHash(file.id);
    if (!scripted && !wanted.has(s)) continue;
    try {
      const chat = chatSummary(file, since, { tokens: scripted });
      tokens.interactive += chat.tokens.interactive;
      tokens.claudeP += chat.tokens.claudeP;
      if (wanted.has(s)) info.set(s, chat);
    } catch {
      // Gone or unreadable: skip it.
    }
  }
  const lines = whereLines({ cur, moves, info, tokens, peaks: weekPeaks(state), pro, homeDir: home(io.env), now, f });
  // Pull, not push: once a day at most, never on the setup day; not the week's Pro mention.
  if (!pro && io.state && !onSetupDay(io.state, now) && proHintDue(io, 'where')) {
    // A Max or Ultra version of this line waits for the terminal to know the plan (Claude Code doesn't pass it).
    lines.push(`Pro shows every chat, each folder and branch, each model, use outside Claude Code, and your last 4 weeks: ${io.self.say} pro`);
    track(io.env, io.state, 'notice', 'where_pro', now);
  }
  const gate = limitGateLine(io, now);
  if (gate) lines.push('', gate);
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

// ---------------------------------------------------------------- alerts (0.4)

/** Adds the Stop and Notification hooks when ClaudeKit is set up and they're missing. True if it added them. */
function ensureAlertHooks(io) {
  const installed = readInstalled(io.env);
  if (typeof installed.command !== 'string' || !installed.command) return false;
  const { settings, exists } = readSettings(io.env);
  let next = settings;
  let changed = false;
  for (const event of ALERT_HOOK_EVENTS) {
    const added = addHook(next, event, `${installed.command} alerts --hook`, { async: true, timeout: 30 });
    next = added.settings;
    changed = changed || added.changed;
  }
  // 0.5.1: and "Claude is back" (StopFailure), which `backup --auto off` took out in 0.5.0.
  if (!hasOurHook(next, 'StopFailure')) {
    next = addHook(next, 'StopFailure', `${installed.command} notify --hook`, { async: true, timeout: 30 }).settings;
    changed = true;
  }
  // 0.5.0: and the daily line's hook (shown from tomorrow).
  if (!hasOurHook(next, DAILY_HOOK_EVENT)) {
    next = addHook(next, DAILY_HOOK_EVENT, `${installed.command} __since --hook`, { timeout: DAILY_HOOK_TIMEOUT_S }).settings;
    changed = true;
    const state = io.state ?? loadTerminal(io.env, io.now());
    state.dailyFrom = localDay(io.now());
    saveTerminal(state, io.env);
  }
  if (changed) writeSettings(io.env, next, { exists });
  return changed;
}

function alertHooksIn(io) {
  try {
    const { settings } = readSettings(io.env);
    return ALERT_HOOK_EVENTS.every((event) => hasOurHook(settings, event));
  } catch {
    return false;
  }
}

/** 0.5.0: which "Claude is back" this person has: 'pro' (every time), 'free' (the free one, unused) or null (used). */
function backWords(io, state) {
  if (proStatus(io.env, state, io.now()).pro) return 'pro';
  return state.freeBack ? null : 'free';
}

function afterText(ms) {
  return ms <= 0 ? 'every reply' : `replies that take ${Math.round(ms / 1000)} s or more`;
}

async function alertsCommand(argv, io) {
  const { words } = parseArgs(argv);
  const state = io.state ?? loadTerminal(io.env, io.now());
  const say = io.self.say;
  const what = (words[0] ?? 'status').toLowerCase();
  if (ALERT_MODES.includes(what)) {
    state.alerts = what;
    delete state.alertsOffBy;
    if (what === 'off') {
      // 0.5.0: a "Claude is back" still waiting goes too; the free one, if it was that, stays unused.
      const armed = readAlert(io.env);
      if (armed) {
        if (armed.free) delete state.freeBack;
        clearAlert(io.env);
      }
    }
    saveTerminal(state, io.env);
    const back = backWords(io, state);
    if (what === 'on') {
      const added = ensureAlertHooks(io);
      io.out([
        `Alerts are on: a desktop alert when Claude finishes (${afterText(finishedAfterMs(state))}) or needs you, and at 70% and 90% of a limit.`,
        added ? "Added Claude Code's Stop and Notification hooks for them; they start with your next Claude Code session." : '',
      ].filter(Boolean).join('\n'));
    } else if (what === 'quiet') {
      const stays = back === 'pro' ? 'The 70% and 90% limit alerts and "Claude is back" stay on.'
        : back === 'free' ? 'The 70% and 90% limit alerts and your one free "Claude is back" stay on.'
          : 'The 70% and 90% limit alerts stay on.';
      io.out(`Alerts are quiet: no "Claude finished" or "Claude needs you" alerts, no daily line and no Pro mentions until you turn them back on (${say} alerts on). ${stays}`);
    } else {
      const including = back === 'pro' ? ', including "Claude is back"'
        : back === 'free' ? ', including your free "Claude is back" (it stays unused until you turn alerts on)' : '';
      io.out(`Alerts are off: no desktop alerts and no daily line from ClaudeKit${including}. The status line stays. On again: ${say} alerts on`);
    }
    return 0;
  }
  if (what === 'after') {
    const seconds = Number(words[1]);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error(`Give a number of seconds from 0 to 3600: ${say} alerts after 60 (0 alerts on every reply)`);
    state.alertsAfter = seconds;
    saveTerminal(state, io.env);
    io.out(`"Claude finished" alerts now come for ${afterText(seconds * 1000)}.`);
    return 0;
  }
  if (what === 'test') {
    const project = basename(io.cwd) || 'Claude Code';
    await (io.hookNotify ?? io.notify)('Claude finished', `${project}: your reply is ready.`);
    io.out("Sent a test alert. Didn't see it? Check that notifications are allowed for your terminal (on a Mac, for Script Editor; on Windows, for Windows PowerShell).");
    return 0;
  }
  if (what !== 'status') throw new Error(`Unknown: alerts ${what}. Try: ${say} alerts on | quiet | off | after <seconds> | test`);
  const mode = alertMode(state);
  const lines = [
    mode === 'on'
      ? `Alerts are on: "Claude finished" (${afterText(finishedAfterMs(state))}), "Claude needs you", and 70% and 90% of a limit.`
      : mode === 'quiet'
        ? `Alerts are quiet: only the 70% and 90% limit alerts${{ pro: ', and "Claude is back"', free: ', and your one free "Claude is back"' }[backWords(io, state)] ?? ''}.`
        : 'Alerts are off.',
  ];
  if (mode !== 'off' && readInstalled(io.env).command && !alertHooksIn(io)) {
    lines.push(`The "Claude finished / needs you" hooks aren't in Claude Code yet. Add them: ${say} alerts on`);
  }
  lines.push(`Change: ${say} alerts on | quiet | off | after <seconds> | test`);
  io.out(lines.join('\n'));
  return 0;
}

/** The Stop and Notification hooks: maybe one desktop alert. Quiet, always exits 0. */
async function alertsFromHook(io) {
  try {
    const input = JSON.parse((await io.readStdin()) || '{}');
    // Removed in this session (Claude Code keeps the hooks it started with): do nothing, write nothing.
    if (!existsSync(installedPath(io.env))) return 0;
    const now = io.now();
    const terminal = loadTerminal(io.env, now);
    const mode = alertMode(terminal);
    if (mode !== 'on') return 0;
    const promptAt = input?.hook_event_name === 'Stop' ? lastPromptAt(input.transcript_path) : null;
    const decision = hookAlert(input, { mode, afterMs: finishedAfterMs(terminal), now, promptAt, recent: loadRecent(io.env), entrypoint: io.env.CLAUDE_CODE_ENTRYPOINT });
    if (decision.kind) {
      saveRecent(io.env, decision.recent);
      await (io.hookNotify ?? io.notify)(decision.title, decision.message);
    }
  } catch {
    // Never in Claude Code's way.
  }
  return 0;
}

// ---------------------------------------------------------------- status line presets (0.4)

const PRESET_SAMPLES = {
  compact: 'ctx 45% │ 5h 62% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM',
  full: 'Opus 5.5 · ctx 45% │ 5h 62% +3% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM · ~13%/day',
  limits: '5h 62% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM',
};
const PRESET_WORDS = {
  compact: 'everything that fits your window; parts drop from the right as it narrows (the default)',
  full: 'everything, even if it wraps to a second row',
  limits: 'only your 5-hour and weekly limits',
};

function lineCommand(argv, io) {
  const { words } = parseArgs(argv);
  const state = io.state ?? loadTerminal(io.env, io.now());
  const want = words[0]?.toLowerCase();
  const current = readPreset(state.line);
  if (!want) {
    const lines = [`Status line: ${current}`, ''];
    for (const name of PRESETS) {
      lines.push(`  ${name === current ? '•' : ' '} ${name.padEnd(9)}${PRESET_WORDS[name]}`);
      lines.push(`              ${PRESET_SAMPLES[name]}`);
    }
    lines.push('', `Change: ${io.self.say} line compact | full | limits`);
    io.out(lines.join('\n'));
    return 0;
  }
  if (!PRESETS.includes(want) && want !== 'minimal') throw new Error(`No status line called "${want}". Choose: ${PRESETS.join(', ')}`);
  state.line = readPreset(want);
  saveTerminal(state, io.env);
  io.out(`Status line: ${state.line}. It changes with Claude Code's next reply, like this:\n  ${PRESET_SAMPLES[state.line]}`);
  return 0;
}

// ---------------------------------------------------------------- the Claude Code plugin (0.4)

/**
 * The plugin's SessionStart hook. On first use, it sets ClaudeKit up (status line, /ck- commands,
 * alerts) with no questions: someone's own status line is kept, with ClaudeKit's below it. What it
 * did, and the usage-counts notice, show once as a message in Claude Code. A plugin version newer
 * than setup's copy refreshes that copy. Once set up from the plugin, a later `remove` is respected:
 * it doesn't set itself up again (the plugin's data folder remembers; reinstalling the plugin starts over).
 * Always exits 0, and prints only the JSON Claude Code reads.
 */
async function pluginStart(_argv, io) {
  try {
    const env = io.env;
    const marker = pluginMarker(env);
    const installed = readInstalled(env);
    const { settings } = readSettings(env);
    const writeMarker = (ok, tries = 1) => {
      try {
        mkdirSync(join(marker, '..'), { recursive: true });
        writeFileSync(marker, `${JSON.stringify({ at: new Date(io.now()).toISOString(), version: VERSION, ok, tries })}\n`);
      } catch {
        // A folder it can't write: the message below still shows.
      }
    };
    if (existsSync(installedPath(env)) && (isOurCommand(settings.statusLine?.command) || installed.chain)) {
      // Set up already (say, with npx first): remember it, so a later `remove` is respected here too.
      if (!existsSync(marker)) writeMarker(true);
      if (installed.app && compareVersions(VERSION, appVersion(env)) > 0) refreshApp(io);
      return 0;
    }
    const before = readMarker(marker);
    // Set up once (and removed since), or failed recently: stay quiet. A failed first run is tried
    // again once a day, three times at most.
    if (before && (before.ok !== false || (before.tries ?? 1) >= 3 || io.now() - Date.parse(before.at) < 86_400_000)) return 0;
    const out = [];
    const err = [];
    const sub = { ...io, out: (t) => out.push(t), err: (t) => err.push(t), ask: null, stdinIsTTY: false, state: undefined, skipTracking: false, self: { run: io.self.run, say: `npx ${PACKAGE}` } };
    const code = await run(['setup', '--ref', 'plugin', '--chain', '--app'], sub);
    writeMarker(code === 0, (before?.tries ?? 0) + 1);
    const say = `npx ${PACKAGE}`;
    // Whatever happened, everything setup said on stderr goes in the message: the usage-counts
    // notice (counts start once it's shown) and, on a failure, the line that says how to fix it.
    const said = err.flatMap((t) => String(t).split('\n')).map((t) => t.trim()).filter((t) => t && t !== SETUP_HELP);
    const alertsOff = alertMode(loadTerminal(env, io.now())) === 'off';
    const message = code === 0
      ? [
        alertsOff
          ? 'ClaudeKit is set up: your limits show in the status line after Claude\'s first reply, on Claude Pro, Max or Ultra. Its /ck- commands start with your next Claude Code session. Alerts are off (on again: npx claudekit-terminal alerts on).'
          : 'ClaudeKit is set up: your limits show in the status line after Claude\'s first reply, on Claude Pro, Max or Ultra, with a desktop alert at 70% and 90% of a limit. Its /ck- commands, and its alerts when Claude finishes or needs you, start with your next Claude Code session.',
        `See your week: ${say} usage · Undo it all: ${say} remove`,
        ...said,
      ].join('\n')
      // The action, then the help link last (Marketing, Dec 10).
      : ['ClaudeKit couldn\'t set itself up.', ...said, `Try in a terminal: ${say} setup`, SETUP_HELP].join('\n');
    io.out(JSON.stringify({ systemMessage: message }));
  } catch {
    // Never in Claude Code's way.
  }
  return 0;
}

/**
 * Where the plugin remembers it set ClaudeKit up: its own data folder (CLAUDE_PLUGIN_DATA). Older
 * Claude Code without one: the plugin's folder, never ~/.claudekit (remove --all deletes that).
 */
function pluginMarker(env) {
  if (env.CLAUDE_PLUGIN_DATA) return join(env.CLAUDE_PLUGIN_DATA, 'setup.json');
  return join(env.CLAUDE_PLUGIN_ROOT || fileURLToPath(new URL('..', import.meta.url)), '.claudekit-setup.json');
}

/** The marker, null when there's none (or it can't be read), {} when it's there but unreadable as JSON. */
function readMarker(path) {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    try {
      return statSync(path).isFile() ? {} : null;
    } catch {
      return null;
    }
  }
}

/** The version of setup's copy in ~/.claudekit/app, or '0.0.0'. */
function appVersion(env) {
  try {
    return JSON.parse(readFileSync(join(appDir(env), 'package.json'), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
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
    if (data?.error !== 'rate_limit' || !existsSync(installedPath(io.env))) return 0;
    const now = io.now();
    const state = loadTerminal(io.env, now);
    io.state = state;
    // 0.5.1: a renewed payer whose key just ended gets it renewed here, not the free path (which used up
    // their free one). The hook runs in the background, so the short wait is nobody's.
    if (!(await currentPro(io, state)).pro) {
      // 0.5.0: the free "Claude is back" once, then the gate.
      freeLimitMoment(io, state, latestReading(loadState(io.env)), now);
      return 0;
    }
    // 0.5.0: alerts off stops this one too (`notify` still sets one when you ask).
    if (alertMode(state) === 'off') return 0;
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
    // 0.5.1: `search` reads the chats Claude Code keeps, not this folder, so it isn't offered for these.
    io.out(`Backed up ${saved} new or changed ${saved === 1 ? 'chat' : 'chats'} to ${dir} (${total} in all, one Markdown file each).\nClaude Code deletes chats after 30 days by default; these copies stay, as plain Markdown files you can open or search with any editor.`);
  }
  return 0;
}

function autoBackup(_words, flags, io) {
  const off = flags.auto === 'off' || flags.off === true || _words[0] === 'off';
  const { settings, exists } = readSettings(io.env);
  // 0.5.1: off takes out the backup's own hook only; the alerts and the daily line stay.
  const result = off ? removeOurHooksFor(settings, 'SessionEnd') : addSessionEndHook(settings, `${io.self.run} backup --quiet`);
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

async function activateCommand(argv, io) {
  const { words } = parseArgs(argv);
  const token = (words[0] ?? '').trim();
  if (!token) throw new Error(`Paste your key after the command: ${io.self.say} activate <key>. Get one from the ClaudeKit popup (Use Pro in your terminal), or with: ${io.self.say} pro`);
  const used = await useKey(token, io);
  if (used.ok && used.kind === 'team') {
    io.out(`Team Pro is on in this terminal until ${fmtDay(used.exp)}. The key is checked on this computer and renews by itself while your team's Pro does.`);
    return 0;
  }
  if (used.ok) {
    io.out(`ClaudeKit Pro is on in this terminal${used.kind === 'trial' ? ' for your free trial' : ''}, until ${fmtDay(used.exp)}. The key is checked on this computer; it renews by itself while your Pro does.`);
    return 0;
  }
  if (used.expired) {
    io.out(`That key ended on ${fmtDay(used.exp)}. Copy a new one from the ClaudeKit popup, or keep Pro: ${io.self.say} pro`);
    return 1;
  }
  if (used.team !== undefined || teamCode(token)) {
    io.out(used.team ? `Your team code is saved, but the key didn't arrive. Try again in a minute: ${io.self.say} pro check` : `${used.reason[0].toUpperCase()}${used.reason.slice(1)}.`);
    return 1;
  }
  throw new Error("That isn't a ClaudeKit Pro key. Copy it again from the ClaudeKit popup: Use Pro in your terminal.");
}

/** The install id this terminal uses for a checkout or a team code, made once and kept. */
function ensureInstallId(io, state) {
  if (!state.installId) {
    state.installId = `ckx_${randomBytes(16).toString('hex')}`;
    saveTerminal(state, io.env);
  }
  return state.installId;
}

async function licenseCommand(argv, io) {
  const { flags } = parseArgs(argv);
  if (flags.forget) {
    forgetKey(io.env);
    io.out('Removed the Pro key from this terminal.');
    return 0;
  }
  const status = await currentPro(io, io.state ?? loadTerminal(io.env, io.now()));
  if (io.state) track(io.env, io.state, 'license', status.via === 'key' ? (status.trial ? 'trial' : 'pro') : status.via === 'grandfather' ? 'grandfather' : status.key === 'expired' ? 'expired' : 'free', io.now());
  if (status.via === 'key') io.out(`ClaudeKit Pro${status.trial ? ' (free trial)' : ''} is on until ${fmtDay(status.exp)}.`);
  else if (status.via === 'grandfather') io.out(`Pro features are free for you until ${fmtDay(GRANDFATHER_UNTIL)}, because you used ClaudeKit in the terminal before 0.3.0. Keep them after that: ${io.self.say} pro`);
  else if (status.key === 'expired' && status.renewal === 'offline') io.out(`Your Pro key ended on ${fmtDay(status.exp)} and ClaudeKit couldn't be reached to renew it. If your Pro is still on, it renews by itself when you're back online.`);
  else if (status.key === 'expired') io.out(`Your Pro key ended on ${fmtDay(status.exp)}. Copy a new one from the ClaudeKit popup, or: ${io.self.say} pro`);
  else io.out(`Free. Pro adds the run-out time from 20% and replies left, notify, all-time search and export, backup, fork and reference: ${io.self.say} pro`);
  return 0;
}

async function proCommand(argv, io) {
  const { words, flags } = parseArgs(argv);
  const state = io.state ?? loadTerminal(io.env, io.now());
  // 0.5.1: a key that ended at a renewal is renewed first, so a payer isn't sent to a second checkout.
  const status = await currentPro(io, state);
  const check = flags.check === true || words[0] === 'check';
  // A paid key: nothing to buy. 0.5.1: a free trial's key no longer hides the checkout (keeping Pro after
  // the trial is exactly what `pro` is for), and `pro check` (the word) checks.
  if (status.via === 'key' && !status.trial && !check) {
    io.out(`ClaudeKit Pro is on in this terminal until ${fmtDay(status.exp)}.`);
    return 0;
  }
  if (status.key === 'expired' && status.renewal === 'offline' && !check) {
    io.out(`Your Pro key ended on ${fmtDay(status.exp)} and ClaudeKit couldn't be reached to renew it. If your Pro is still on, it renews by itself when you're back online; check with: ${io.self.say} license`);
    return 1;
  }
  // A checkout from the terminal uses its own install id, kept so the key can be picked up later.
  ensureInstallId(io, state);
  // During a free trial only a paid key ends the wait (the trial's own key would come back at once).
  const paidOnly = status.via === 'key' && status.trial;
  if (check) return pickUpKey(io, state, 1, { paidOnly });
  const period = words[0] === 'monthly' ? 'monthly' : 'yearly';
  const offer = await fetchOffer(io.env, io.fetch);
  const url = `${apiBase(io.env)}/v1/billing/checkout?period=${period}&installId=${state.installId}&source=terminal`;
  io.out([
    ...(paidOnly ? [`Your free trial of ClaudeKit Pro is on until ${fmtDay(status.exp)}. To keep Pro after it:`, ''] : []),
    'ClaudeKit Pro: the run-out time from 20% and replies left, "Claude is back" notifications, all-time search and export, backups, fork and reference chats in the terminal, plus everything Pro in the browser extension. One licence.',
    offer ? offerLine(offer, io.now()) : 'Prices: claudekit.app/pricing',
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
  return pickUpKey(io, state, 300, { paidOnly });
}

/**
 * Ask for the key every 4 seconds (up to `tries` times); activate it when it arrives. `paidOnly`: during
 * a free trial, the trial's own key doesn't count as the payment arriving.
 */
async function pickUpKey(io, state, tries, { paidOnly = false } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const token = await fetchKeyFor(io.env, io.fetch, state.installId);
    const checked = token ? checkKey(token, io.now()) : null;
    if (checked?.ok && !(paidOnly && checked.payload.trial)) {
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
