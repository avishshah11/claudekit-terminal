// Desktop notifications on macOS (osascript), Windows (a toast through Windows PowerShell) and
// Linux (notify-send). No dependencies. 0.4 moved this out of cli.js so the status line (70% and
// 90% alerts) and Claude Code's hooks ("Claude finished / needs you") share it.

import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';

import { oneLine } from './format.js';

// Windows PowerShell's own app id: a toast needs a registered app, and this one is on every
// Windows 10 and 11 machine.
const WINDOWS_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

/** The PowerShell script that shows a toast with a title and one line of text. */
export function windowsToastScript(title, message) {
  // PowerShell ends a single-quoted string at any of these quote marks, not only ' (a folder like "Bob’s app").
  const text = (value) => String(value).replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/'/g, "''");
  return [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
    '$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
    '$x = $t.GetElementsByTagName("text")',
    `$x.Item(0).AppendChild($t.CreateTextNode('${text(title)}')) > $null`,
    `$x.Item(1).AppendChild($t.CreateTextNode('${text(message)}')) > $null`,
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${WINDOWS_APP_ID}').Show([Windows.UI.Notifications.ToastNotification]::new($t))`,
  ].join('; ');
}

/** AppleScript string literal: only backslash and double quote need escaping. */
function appleString(text) {
  return `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The program and arguments that show a notification on this platform, or null where there's none.
 * Title and text are cut to one clean line first (a project name could hold anything).
 */
export function notifierFor(platform, title, message) {
  const t = oneLine(title, 80);
  const m = oneLine(message, 200);
  if (platform === 'darwin') return ['osascript', ['-e', `display notification ${appleString(m)} with title ${appleString(t)}`]];
  if (platform === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', windowsToastScript(t, m)]];
  if (platform === 'linux') return ['notify-send', ['--app-name=ClaudeKit', t, m]];
  return null;
}

/**
 * Show a desktop notification. Resolves once the notifier has finished (true if it ran without an
 * error). With `detached`, the notifier is started on its own and this resolves at once: the status
 * line exits right after printing, and the notification must outlive it.
 */
export function desktopNotify(title, message, { platform = process.platform, detached = false, spawn = nodeSpawn, execFile = nodeExecFile } = {}) {
  const notifier = notifierFor(platform, title, message);
  if (!notifier) return Promise.resolve(false);
  const [cmd, args] = notifier;
  if (detached) {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      // No notifier installed (notify-send on a bare Linux): never an unhandled error in the status line.
      child.on?.('error', () => {});
      child.unref();
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { windowsHide: true, timeout: 15_000 }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}
