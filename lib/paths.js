// Where things live. Every function takes `env` so tests can point at a temp folder.
//   CLAUDE_CONFIG_DIR  Claude Code's own folder (default ~/.claude), as Claude Code reads it
//   CLAUDEKIT_HOME     ClaudeKit's folder (default ~/.claudekit): usage numbers, pins, briefs, references

import { homedir } from 'node:os';
import { join } from 'node:path';

export function home(env = process.env) {
  return env.HOME || env.USERPROFILE || homedir();
}

export function claudeDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || join(home(env), '.claude');
}

export function kitDir(env = process.env) {
  return env.CLAUDEKIT_HOME || join(home(env), '.claudekit');
}

export const settingsPath = (env) => join(claudeDir(env), 'settings.json');
export const skillsDir = (env) => join(claudeDir(env), 'skills');
export const projectsDir = (env) => join(claudeDir(env), 'projects');
export const usagePath = (env) => join(kitDir(env), 'usage.json');
export const installedPath = (env) => join(kitDir(env), 'installed.json');
export const pinsDir = (env) => join(kitDir(env), 'pins');
export const briefsDir = (env) => join(kitDir(env), 'briefs');
export const referencesDir = (env) => join(kitDir(env), 'references');
export const defaultBackupDir = (env) => join(home(env), 'claudekit-backup');
/** 0.3.3: setup's own copy of ClaudeKit, which the status line and /ck- commands run (no npx, no global install). */
export const appDir = (env) => join(kitDir(env), 'app');
export const updatePath = (env) => join(kitDir(env), 'update.json');
/** 0.3.4: an armed "Claude is back" alert (when, and the background waiter's pid). */
export const alertPath = (env) => join(kitDir(env), 'alert.json');

/** How Claude Code names a project folder: every character that isn't a letter or digit becomes "-". */
export function projectFolderName(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

/** A short, file-safe slug: "Review a diff" → "review-a-diff". */
export function slugify(text, max = 40) {
  const slug = String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'untitled';
}
