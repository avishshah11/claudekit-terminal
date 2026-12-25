// Changes to Claude Code's settings.json that `setup` and `remove` make. Pure: each function
// takes the settings object and returns a new one, leaving everything else as it was.

const OURS = /claudekit-(terminal|statusline)/;

export function isOurCommand(command) {
  return typeof command === 'string' && OURS.test(command);
}

/**
 * Point the status line at ClaudeKit. Someone else's status line is kept unless `force`.
 * @returns {{ settings: object, changed: boolean, previous: object|null, kept: object|null }}
 */
export function applyStatusLine(settings, command, { force = false } = {}) {
  const current = settings.statusLine;
  const ours = current && typeof current === 'object' && isOurCommand(current.command);
  if (current && !ours && !force) return { settings, changed: false, previous: null, kept: current };
  if (ours && current.command === command && current.type === 'command') return { settings, changed: false, previous: null, kept: null };
  const next = { ...(ours ? current : {}), type: 'command', command };
  return {
    settings: { ...settings, statusLine: next },
    changed: true,
    previous: current && !ours ? current : null,
    kept: null,
  };
}

/** Take ClaudeKit's status line out, putting back the one it replaced (if any). */
export function removeStatusLine(settings, previous) {
  if (!settings.statusLine || !isOurCommand(settings.statusLine.command)) return { settings, changed: false };
  const next = { ...settings };
  if (previous && typeof previous === 'object') next.statusLine = previous;
  else delete next.statusLine;
  return { settings: next, changed: true };
}

function hookGroups(settings, event) {
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
  return Array.isArray(hooks[event]) ? hooks[event] : [];
}

export function hasOurHook(settings, event = 'SessionEnd') {
  return hookGroups(settings, event).some((g) => Array.isArray(g?.hooks) && g.hooks.some((h) => isOurCommand(h?.command)));
}

/** Add a SessionEnd hook that runs `command` (once). */
export function addSessionEndHook(settings, command) {
  return addHook(settings, 'SessionEnd', command, { timeout: 60 });
}

/**
 * Add a ClaudeKit hook for `event` (once; an older ClaudeKit command for it is replaced).
 * 0.3.4 adds StopFailure (a usage limit stopped Claude), run in the background (`async`).
 */
export function addHook(settings, event, command, extra = {}) {
  const groups = hookGroups(settings, event);
  const wanted = { type: 'command', command, ...extra };
  const ours = groups.flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks.filter((h) => isOurCommand(h?.command)) : []));
  if (ours.length === 1 && JSON.stringify(ours[0]) === JSON.stringify(wanted)) return { settings, changed: false };
  const others = groups
    .map((g) => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurCommand(h?.command)) } : g))
    .filter((g) => !Array.isArray(g?.hooks) || g.hooks.length > 0);
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? { ...settings.hooks } : {};
  hooks[event] = [...others, { hooks: [wanted] }];
  return { settings: { ...settings, hooks }, changed: true };
}

/**
 * Remove ClaudeKit's hooks for one event only, leaving its other hooks and everyone else's. 0.5.1:
 * `backup --auto off` takes out the SessionEnd backup alone (0.5.0 took every ClaudeKit hook with it,
 * "Claude is back" included).
 */
export function removeOurHooksFor(settings, event) {
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : null;
  if (!hooks || !Array.isArray(hooks[event])) return { settings, changed: false };
  const one = removeOurHooks({ hooks: { [event]: hooks[event] } });
  if (!one.changed) return { settings, changed: false };
  const nextHooks = { ...hooks };
  if (one.settings.hooks?.[event]) nextHooks[event] = one.settings.hooks[event];
  else delete nextHooks[event];
  const next = { ...settings };
  if (Object.keys(nextHooks).length > 0) next.hooks = nextHooks;
  else delete next.hooks;
  return { settings: next, changed: true };
}

/** Remove every ClaudeKit hook, dropping groups and events left empty. */
export function removeOurHooks(settings) {
  if (!settings.hooks || typeof settings.hooks !== 'object') return { settings, changed: false };
  let changed = false;
  const hooks = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) {
        kept.push(group);
        continue;
      }
      const inner = group.hooks.filter((h) => !isOurCommand(h?.command));
      if (inner.length !== group.hooks.length) changed = true;
      if (inner.length > 0) kept.push({ ...group, hooks: inner });
    }
    if (kept.length > 0) hooks[event] = kept;
    else if (groups.length > 0) changed = true;
  }
  if (!changed) return { settings, changed: false };
  const next = { ...settings };
  if (Object.keys(hooks).length > 0) next.hooks = hooks;
  else delete next.hooks;
  return { settings: next, changed: true };
}
