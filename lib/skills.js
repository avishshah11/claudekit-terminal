// The /ck- commands ClaudeKit adds to Claude Code, as personal skills in ~/.claude/skills/ck-*/.
// They run only when you type them (disable-model-invocation), like the extension's prompt
// library: three ClaudeKit commands (/ck-handoff, /ck-optimize, /ck-pin), the free prompt packs
// (the same prompts as the extension's packs, kept in step by a test), and prompts you save.

import { readFileSync } from 'node:fs';

import { slugify } from './paths.js';

const PACKS = JSON.parse(readFileSync(new URL('./packs.json', import.meta.url), 'utf8'));

export const PACK_IDS = PACKS.packs.map((p) => p.id);
export const DEFAULT_PACKS = ['developers'];

export function packList() {
  return PACKS.packs.map((p) => ({ id: p.id, name: p.name, audience: p.audience, count: p.prompts.length }));
}

/** YAML-safe one-line value. */
function yamlValue(text) {
  return JSON.stringify(String(text).replace(/\s+/g, ' ').trim());
}

function skillFile({ description, argumentHint, allowedTools, body }) {
  const lines = ['---', `description: ${yamlValue(description)}`];
  if (argumentHint) lines.push(`argument-hint: ${yamlValue(argumentHint)}`);
  if (allowedTools) lines.push(`allowed-tools: ${yamlValue(allowedTools)}`);
  lines.push('disable-model-invocation: true', '---', '', body.trim(), '');
  return lines.join('\n');
}

export const skillName = (name) => `ck-${slugify(name, 40)}`;


/** The ClaudeKit commands. Paths (and, for /ck-recall, the command that runs ClaudeKit) are written in at install time. */
export function coreSkills({ briefsDir, pinsDir, say = 'claudekit-terminal', run = say }) {
  const handoffText = PACKS.limitSaver.prompts.find((p) => p.name === 'Handoff brief').text;
  return [
    {
      name: 'ck-handoff',
      kind: 'core',
      content: skillFile({
        description: 'ClaudeKit Handoff Brief: write a brief of this session (goal, decisions, done, next steps) and save it, so you can pick up in a new session or another AI before a limit cuts you off.',
        body: `${handoffText}\n\nAlso list the files that matter, with their paths, and any commands to run next.\n\nSave the brief as a Markdown file in ${briefsDir} named <this folder's name>-<YYYY-MM-DD-HHMM>.md (create the folder if it doesn't exist). Then show me the brief and where you saved it, and end with this line:\nTo continue in a fresh session, run: ${say} brief --start`,
      }),
    },
    {
      name: 'ck-optimize',
      kind: 'core',
      content: skillFile({
        description: 'ClaudeKit prompt optimizer: rewrites your draft prompt for a clearer result and shows the token change. It does not run the prompt.',
        argumentHint: '[your draft prompt]',
        body: "Rewrite my draft prompt below so it gets a better result from Claude: state the goal, the context that matters, the constraints, and the output I want. Keep my meaning and anything specific I wrote; cut filler. Don't do the task itself.\n\nReply with:\n1. The rewritten prompt in one code block\n2. One line: about N tokens before → about N after\n3. Up to 3 short notes on what changed\n\nMy draft:\n$ARGUMENTS",
      }),
    },
    {
      name: 'ck-pin',
      kind: 'core',
      content: skillFile({
        description: `ClaudeKit pin: saves the key point of your last answer (or what I name) to this folder's pins. List them with: ${say} pins`,
        argumentHint: '[what to pin, or leave empty for the last answer]',
        body: `Add a pin to ${pinsDir}/<this folder's name>.md (create the folder and file if they don't exist). Append to the file; never rewrite what is already there. Use this shape:\n\n## <a one-line title> · <today's date and time>\n<the text to keep: "$ARGUMENTS" if I gave something to pin, otherwise the key point of your last answer, quoted exactly; code goes in a code block>\n\nThen reply with only: Pinned: <title>`,
      }),
    },
    // 0.3.4: what past chats said, brought into this one. ClaudeKit runs the search before Claude
    // sees the prompt (the skill's !`command`), so it costs no tool call; free covers 7 days.
    {
      name: 'ck-recall',
      kind: 'core',
      content: skillFile({
        description: `ClaudeKit recall: brings what your past Claude Code chats said about something into this chat. Same search as: ${say} search`,
        argumentHint: '<words to look for>',
        allowedTools: `Bash(${run} recall *)`,
        body: `What my past Claude Code chats said about "$ARGUMENTS", found by ClaudeKit:\n\n!\`${run} recall $ARGUMENTS\`\n\nKeep this as context for what I ask next. Reply with a short summary of what's relevant (or that nothing matched), naming the chats it came from, then wait for my question.`,
      }),
    },
  ];
}

/** The Limit Saver prompts (minus Handoff brief, which /ck-handoff covers) and one pack. */
export function packSkills(packId) {
  const pack = PACKS.packs.find((p) => p.id === packId);
  if (!pack) throw new Error(`No pack called "${packId}". Packs: ${PACK_IDS.join(', ')}`);
  return pack.prompts.map((prompt) => promptSkill(prompt, `${pack.name} pack`, packId));
}

export function limitSaverSkills() {
  return PACKS.limitSaver.prompts
    .filter((p) => p.name !== 'Handoff brief')
    .map((prompt) => promptSkill(prompt, 'Limit Saver', 'limit-saver'));
}

function promptSkill(prompt, from, pack) {
  return {
    name: skillName(prompt.name),
    kind: 'pack',
    pack,
    content: skillFile({
      description: `${prompt.name} (ClaudeKit ${from}). ${prompt.why}`,
      argumentHint: /\[[^\]]+\]/.test(prompt.text) ? '[fill in the parts in brackets]' : undefined,
      body: prompt.text,
    }),
  };
}

/** A prompt you save with `claudekit-terminal prompts add`. */
export function myPromptSkill(name, text) {
  return {
    name: skillName(name),
    kind: 'mine',
    title: String(name).trim(),
    content: skillFile({ description: `Your ClaudeKit prompt: ${String(name).trim()}`, body: text }),
  };
}

/** Read the prompt text back out of a skill file (everything after the front matter). */
export function skillBody(content) {
  const m = String(content).match(/^---\n[\s\S]*?\n---\n\n?([\s\S]*)$/);
  return (m ? m[1] : String(content)).trim();
}

export function skillDescription(content) {
  const m = String(content).match(/^description: (.*)$/m);
  if (!m) return '';
  try {
    return JSON.parse(m[1]);
  } catch {
    return m[1];
  }
}
