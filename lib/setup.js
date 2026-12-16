// `setup` and `remove`: the only places ClaudeKit writes to Claude Code's folder. It changes
// settings.json (status line, and the backup hook if you ask for it) after saving a copy next to
// it, and adds or removes its own ~/.claude/skills/ck-* folders. What it installed is listed in
// ~/.claudekit/installed.json, so `remove` takes out exactly that and nothing of yours.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { briefsDir, installedPath, kitDir, pinsDir, settingsPath, skillsDir } from './paths.js';
import {
  addHook,
  addSessionEndHook,
  applyStatusLine,
  hasOurHook,
  isOurCommand,
  removeOurHooks,
  removeStatusLine,
} from './settings.js';
import { coreSkills, limitSaverSkills, packSkills } from './skills.js';
import { removeApp } from './update.js';

export const PACKAGE = 'claudekit-terminal';

/** How this copy was started: through npx, an installed command, or straight from source. */
export function selfCommand(argv1 = process.argv[1]) {
  let real = argv1 || '';
  try {
    real = realpathSync(argv1);
  } catch {
    // Keep the path as given.
  }
  if (/[\\/]_npx[\\/]/.test(real)) return { run: `npx -y ${PACKAGE}`, say: `npx ${PACKAGE}` };
  if (new RegExp(`[\\\\/]node_modules[\\\\/]${PACKAGE}[\\\\/]`).test(real)) return { run: PACKAGE, say: PACKAGE };
  // Setup's own copy (0.3.3): people type npx, never the copy's path.
  if (/[\\/]\.claudekit[\\/]app[\\/]bin[\\/]/.test(real)) return { run: `node ${JSON.stringify(real)}`, say: `npx ${PACKAGE}` };
  return { run: `node ${JSON.stringify(real)}`, say: `node ${JSON.stringify(real)}` };
}

export function readSettings(env) {
  const path = settingsPath(env);
  if (!existsSync(path)) return { settings: {}, exists: false, path };
  const raw = readFileSync(path, 'utf8');
  if (raw.trim() === '') return { settings: {}, exists: true, path };
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error(`${path} isn't valid JSON, so ClaudeKit left it alone. Fix it, then run this again.`), { code: 'CK_SETTINGS_PARSE' });
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw Object.assign(new Error(`${path} isn't a JSON object, so ClaudeKit left it alone.`), { code: 'CK_SETTINGS_PARSE' });
  }
  return { settings, exists: true, path };
}

/** Write settings.json, first saving the old one as settings.json.claudekit-backup. */
export function writeSettings(env, settings, { exists }) {
  const path = settingsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  if (exists) copyFileSync(path, `${path}.claudekit-backup`);
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

export function readInstalled(env) {
  try {
    const data = JSON.parse(readFileSync(installedPath(env), 'utf8'));
    return { v: 1, skills: {}, previousStatusLine: null, ...data };
  } catch {
    return { v: 1, skills: {}, previousStatusLine: null };
  }
}

export function writeInstalled(env, installed) {
  mkdirSync(kitDir(env), { recursive: true });
  writeFileSync(installedPath(env), `${JSON.stringify(installed, null, 2)}\n`);
}

/**
 * Write skills. A ck- folder that ClaudeKit didn't make is yours and is left alone.
 * @returns {{ written: string[], skipped: string[] }}
 */
export function installSkills(env, installed, skills) {
  const written = [];
  const skipped = [];
  for (const skill of skills) {
    const dir = join(skillsDir(env), skill.name);
    if (existsSync(dir) && !installed.skills[skill.name]) {
      skipped.push(skill.name);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skill.content);
    const record = { kind: skill.kind };
    if (skill.pack) record.pack = skill.pack;
    if (skill.title) record.title = skill.title;
    installed.skills[skill.name] = record;
    written.push(skill.name);
  }
  return { written, skipped };
}

export function removeSkills(env, installed, names) {
  const removed = [];
  for (const name of names) {
    if (!installed.skills[name] || !/^ck-[a-z0-9-]+$/.test(name)) continue;
    rmSync(join(skillsDir(env), name), { recursive: true, force: true });
    delete installed.skills[name];
    removed.push(name);
  }
  return removed;
}

/** Run one step of setup; an error says which step it came from (`setup_error`, 0.4). */
export function inStep(step, fn) {
  try {
    return fn();
  } catch (error) {
    if (error && typeof error === 'object' && !error.step) error.step = step;
    throw error;
  }
}

/** 0.4: the hooks behind "Claude finished / needs you". They run in the background (async). */
export const ALERT_HOOK_EVENTS = ['Stop', 'Notification'];

/**
 * 0.5.0: the once-a-day "since yesterday" line at the first Claude Code session of a day. A SessionStart
 * hook whose JSON shows the line to you (systemMessage), never to Claude. It reads two small files, never
 * the network, and Claude Code stops it after 5 seconds.
 */
export const DAILY_HOOK_EVENT = 'SessionStart';
export const DAILY_HOOK_TIMEOUT_S = 5;

/**
 * One command sets everything up.
 * @param {object} opts
 * @param {string} opts.run      the command Claude Code should run (e.g. "npx -y claudekit-terminal")
 * @param {string} opts.say      how to tell the person to run it
 * @param {boolean} [opts.force] replace someone else's status line
 * @param {string[]} [opts.packs] prompt packs to add as commands
 * @param {boolean} [opts.autoBackup] back up chats after every session
 * @param {boolean} [opts.app] `run` is setup's own copy in ~/.claudekit/app (0.3.3), which `remove` deletes
 * @param {boolean} [opts.chain] keep someone's own status line and show ClaudeKit's below it (0.3.4)
 * @param {boolean} [opts.alert] the hooks: StopFailure, which arms "Claude is back" at a usage limit (0.3.4),
 *   and Stop and Notification, for "Claude finished / needs you" (0.4)
 * @param {boolean} [opts.finished] the Stop and Notification hooks (default: with `alert`); an update
 *   keeps what people had, so it never adds alerts they didn't set up
 * @param {boolean} [opts.daily] 0.5.0: the SessionStart hook for the "since yesterday" line (default: with `alert`)
 */
export function setup(env, { run, say, force = false, packs = ['developers'], autoBackup = false, app = false, chain = false, alert = true, finished = alert, daily = alert }) {
  const { settings, exists } = inStep('settings', () => readSettings(env));
  const installed = readInstalled(env);
  const current = settings.statusLine;
  const theirs = current && typeof current === 'object' && !isOurCommand(current.command) ? current : null;
  // Chained already (setup run again): stay chained.
  const chained = (chain && theirs) || (!theirs && installed.chain && /\s--chain\b/.test(current?.command ?? ''));
  const status = applyStatusLine(settings, `${run} statusline${chained ? ' --chain' : ''}`, { force: force || Boolean(chained) });
  let next = status.settings;
  let changed = status.changed;
  if (status.previous) installed.previousStatusLine = status.previous;
  if (chained && theirs) installed.chain = theirs.command;
  else if (!chained) delete installed.chain;
  if (alert) {
    const hook = addHook(next, 'StopFailure', `${run} notify --hook`, { async: true, timeout: 30 });
    next = hook.settings;
    changed = changed || hook.changed;
  }
  if (finished) {
    for (const event of ALERT_HOOK_EVENTS) {
      const added = addHook(next, event, `${run} alerts --hook`, { async: true, timeout: 30 });
      next = added.settings;
      changed = changed || added.changed;
    }
  }
  const hadDaily = hasOurHook(next, DAILY_HOOK_EVENT);
  if (daily) {
    const added = addHook(next, DAILY_HOOK_EVENT, `${run} __since --hook`, { timeout: DAILY_HOOK_TIMEOUT_S });
    next = added.settings;
    changed = changed || added.changed;
  }
  if (autoBackup) {
    const hook = addSessionEndHook(next, `${run} backup --quiet`);
    next = hook.settings;
    changed = changed || hook.changed;
  }
  if (changed) inStep('settings', () => writeSettings(env, next, { exists }));

  const skills = [
    ...coreSkills({ briefsDir: briefsDir(env), pinsDir: pinsDir(env), say, run }),
    ...limitSaverSkills(),
    ...packs.flatMap((id) => packSkills(id)),
  ];
  const { written, skipped } = inStep('commands', () => installSkills(env, installed, skills));
  installed.command = run;
  installed.say = say;
  if (app) installed.app = true;
  else delete installed.app;
  installed.updated = new Date().toISOString();
  inStep('copy', () => writeInstalled(env, installed));
  return {
    statusLine: status.kept ? { kept: status.kept } : { command: `${run} statusline${chained ? ' --chain' : ''}`, changed: status.changed, chained: Boolean(chained) },
    replaced: status.previous,
    written,
    skipped,
    autoBackup: hasOurHook(next),
    alert: hasOurHook(next, 'StopFailure'),
    finished: hasOurHook(next, 'Stop'),
    daily: hasOurHook(next, DAILY_HOOK_EVENT),
    dailyAdded: !hadDaily && hasOurHook(next, DAILY_HOOK_EVENT),
    settingsPath: settingsPath(env),
    backupSaved: changed && exists,
  };
}

/** Undo setup. `all` also deletes ~/.claudekit (usage numbers, pins, briefs, references). */
export function remove(env, { all = false } = {}) {
  const installed = readInstalled(env);
  let settingsChanged = false;
  let settingsError = null;
  try {
    const { settings, exists } = readSettings(env);
    const a = removeStatusLine(settings, installed.previousStatusLine);
    const b = removeOurHooks(a.settings);
    if (a.changed || b.changed) {
      writeSettings(env, b.settings, { exists });
      settingsChanged = true;
    }
  } catch (error) {
    settingsError = error.message;
  }
  const removed = removeSkills(env, installed, Object.keys(installed.skills));
  if (installed.app) removeApp(env);
  if (all) rmSync(kitDir(env), { recursive: true, force: true });
  else rmSync(installedPath(env), { force: true });
  return { settingsChanged, settingsError, removed, deletedData: all, restored: installed.previousStatusLine };
}
