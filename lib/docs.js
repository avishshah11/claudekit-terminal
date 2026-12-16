// The built-in help and docs. `say` is how this copy is run (e.g. "npx claudekit-terminal").

import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export const HELP = (say = 'claudekit-terminal') => `ClaudeKit for the terminal ${VERSION} · claudekit.app

Set up (one command):
  npx claudekit-terminal setup    status line, alerts and /ck- commands in Claude Code
  setup --key <key>               the same, and turns on Pro with a key from the ClaudeKit popup
  ${say} remove        undo it (--all also deletes ~/.claudekit)
  In Claude Code, as a plugin: see "docs" (it sets itself up on first use)

Your limits:
  usage           every limit, what prompts cost, the run-out time from 70% (Pro: from 20%, replies left)
  week            your Claude week: busiest day, days active, limit hits
  where           where your week went: by day, today, and the chats that used the most (Pro: every chat, folder, branch and model, use outside Claude Code, 4 weeks)
  alerts          desktop alerts: Claude finished or needs you, 70% and 90% of a limit (on, quiet, off)
  line            the status line's layout: compact (fits your window), full or limits
  notify     Pro  "Claude is back": a notification when your limit resets, even after you've left (free the first time a limit stops Claude)

Your chats (Claude Code's own files on this computer):
  search          search your chats from the last 7 days (Pro: every chat)
  recall          what past chats said about something, for Claude (/ck-recall runs it)
  map [chat]      numbered outline of a chat
  export          save a chat from the last 7 days as Markdown or text (Pro: any chat, json, --turns)
  backup     Pro  every chat as Markdown in ~/claudekit-backup (--auto: after each session)
  fork       Pro  open a copy of a chat to try another direction
  reference  Pro  save a chat to bring into another one with @
  brief           your last Handoff Brief (Pro: --start a new session, --to codex in Codex)
  pins            what you pinned with /ck-pin (pin "text" adds one)

Prompts:
  prompts         your /ck- commands (add, remove, show, packs, pack <name>)
  tokens [file]   count words and tokens (or pipe text in)

ClaudeKit Pro (one licence with the browser extension):
  pro             get Pro from the terminal (checkout opens in your browser)
  activate <key>  use a key copied from the ClaudeKit popup, or a team code
  license         what Pro this terminal has
  telemetry off   stop the anonymous usage counts (or DO_NOT_TRACK=1)

  docs            every feature, explained

Run each as: ${say} <command>
[chat] is the newest chat in this folder unless you give a session id or words from its title.`;

export const DOCS = (say = 'claudekit-terminal') => `ClaudeKit for the terminal ${VERSION}
Your Claude limits, chats and prompts in the terminal, with the ClaudeKit browser extension
(claudekit.app). No account. Seeing your limits is free; acting on them is ClaudeKit Pro, one
licence for the terminal and the browser.

SET UP
  npx claudekit-terminal setup                     status line, alerts and /ck- commands. That's all.
  npx claudekit-terminal setup --key <key>         the same, and turns on ClaudeKit Pro with the key
                                                   from the ClaudeKit popup (Use Pro in your terminal)
                                                   or a team code; already set up, it only adds the key
  npx claudekit-terminal setup --packs developers,agents,marketing    more prompt packs
  npx claudekit-terminal setup --no-packs          only the ClaudeKit commands and Limit Saver
  npx claudekit-terminal setup --auto-backup       also back up your chats after every session
  npx claudekit-terminal setup --chain             keep your own status line, ClaudeKit's below it
  npx claudekit-terminal setup --force             replace a status line you already have
  npx claudekit-terminal setup --no-alert          without alerts or their hooks
  Or in Claude Code itself, as a plugin (Claude Code 2.1.275 or newer):
    /plugin install claudekit --marketplace avishshah11/claudekit-terminal
  The plugin sets ClaudeKit up the first time Claude Code starts with it (keeping a status line
  you already have, with ClaudeKit's below it).
  ${say} remove [--all]          undo it all; --all also deletes ~/.claudekit (never chat backups)
  Setup keeps its own copy in ~/.claudekit/app, so the status line starts fast, and that copy
  updates itself once a day. It saves your old settings as settings.json.claudekit-backup and
  only changes what it added.

FREE AND PRO
  Free: the status line (model, context, 5-hour and weekly use and resets, what a prompt cost, the
        daily budget, the "use it" nudge, the near-limit hint, the warning before Claude Code
        deletes chats), the 5-hour and weekly run-out times once a limit is 70% used, alerts
        (Claude finished or needs you, 70% and 90% of a limit), "Claude is back" the first time a
        limit stops Claude, usage, week, where (by day, today, the top 3 chats), the daily "since
        yesterday" line, search and export of chats from the last 7 days, prompts and packs, /ck-
        commands, tokens, pins, map, brief.
  Pro:  the run-out times from 20% used and replies left (status line, usage and the 90% alert),
        notify ("Claude is back" every time, even after you've left the terminal), where in full
        (every chat, folder, branch and model, use outside Claude Code, 4 weeks), search and export
        of every chat, export as JSON and --turns ranges, backup (and --auto), fork, reference,
        brief --start, brief --to codex.
  If you used ClaudeKit in the terminal before 0.3.0, everything stays free for you until
  Jan 31, 2027.
  pro             shows the price and opens a checkout in your browser; the key arrives by itself
                  (or later: ${say} pro check). pro monthly for monthly.
  activate <key>  a key from the ClaudeKit popup (Use Pro in your terminal), or a team code
                  (CK-TEAM-…) from your team's admin. Keys are checked on
                  your computer and renew by themselves while your Pro does.
  license         what Pro this terminal has (--forget removes the key)

THE STATUS LINE (inside Claude Code)
  Opus 5.5 · ctx 45% │ 5h 62% +3% · resets 3:10 PM · out ~2:40 PM · ~6 replies left │ week 41% · Thu 9:00 AM · ~13%/day
  ctx 45%         how full this chat's context window is
  5h 62%          your 5-hour session limit used (green, yellow from 70%, red from 90%)
  +3%             what your current prompt has cost of the session so far
  resets 3:10 PM  when the session resets, in your time (at 100%: "back 3:10 PM")
  out ~2:40 PM    when you run out at your pace over the last hour (from 70% used; Pro: from 20%)
  ~6 replies left Pro: about how many prompts are left at your pace on this model (from 50% used)
  week 41%        your weekly limit, when it resets, and a daily budget (~13%/day)
  out ~Thu 4 PM   when your weekly limit runs out at your pace (from 70% used; Pro: from 20%);
                  "~78% at reset" if it won't
  use it          in the last day before the weekly reset with 25%+ left: unused limit doesn't roll over
  spend 63%       a spend limit, when your plan has one
  near limit      at 90%: type /ck-handoff to save your context before you're cut off
  alert on (free once)
                  at a limit: your one free "Claude is back" is set (Pro: "alert on"). Once it's
                  used, a free line may say "alert: ${say} pro" here, once a week at most.
                  These drop first when the window is narrow
  Claude Code deletes 2 chats ≤3d
                  Claude Code deletes chats older than cleanupPeriodDays (30 by default) without a
                  word; this says when some are due within 3 days and aren't backed up. Once a day
                  at most, for an hour (usage says it too, once a day)
  Limits show for Claude Pro, Max and Ultra plans, after the first reply in a session.
  Layouts (${say} line <name>):
    compact       the default: everything that fits your window; parts drop from the right as
                  it narrows, so the line never wraps (your limits and their %s always stay)
    full          everything, even if it wraps to a second row (the line before 0.4)
    limits        only your 5-hour and weekly limits
  Options: --no-color (or NO_COLOR), --no-history (or CLAUDEKIT_NO_HISTORY=1) keeps no numbers,
  --line <name> for one status line command (say, in a setup of your own).

COMMANDS IN CLAUDE CODE (type them; Claude never runs them on its own)
  /ck-handoff     a Handoff Brief: goal, decisions, done, what's left, key facts and files,
                  saved in ~/.claudekit/briefs. Continue with: ${say} brief --start
  /ck-optimize    rewrites a draft prompt for a clearer result and shows the token change
  /ck-pin         pins your last answer's key point (or what you name) for this folder
  /ck-recall      brings what your past chats said about something into this chat (chats
                  from the last 7 days; Pro: every chat)
  Limit Saver     /ck-compress-and-restart, /ck-plan-before-building, /ck-short-answers-mode,
                  /ck-only-what-changed: make your limit last longer
  Prompt packs    the extension's free packs as commands. Developers is added by default;
                  add more with: ${say} prompts pack agents | marketing
  Your prompts    ${say} prompts add "name" "the prompt"  →  /ck-name

YOUR LIMITS
  usage           every limit with bars and reset times, what your last prompt and this chat
                  cost, per-model cost, days without a limit, the run-out time from 70% used
                  (Pro: from 20%, and replies left)
  week            your Claude week: weekly % used, busiest day, days active, limit hits, by day
  where           where your week went: by day, today, and the chats that used the most (Pro: every
                  chat, folder, branch and model, use outside Claude Code, 4 weeks). If you run
                  claude -p: this week's tokens, interactive and claude -p, from the chat files here
                  (claude -p never shows in your limit %). ClaudeKit's estimate from Claude Code's own
                  usage numbers, whole percents; use outside Claude Code counts toward the same week
  since yesterday once a day, at your first Claude Code session: yesterday's share of your week and
                  where it's heading (off: ${say} alerts quiet). From ClaudeKit's readings; all your
                  Claude use counts. Shown to you, not to Claude; not on the day you set up
  alerts          desktop alerts, free, on macOS, Windows and Linux (notify-send):
                    Claude finished   {project}: your reply is ready (replies that take 30 s or
                                      more; alerts after <seconds> changes it, 0 for every reply)
                    Claude needs you  {project}: Claude is waiting for your answer (a permission,
                                      a question, or a minute of waiting after a reply)
                    70% and 90%       of your 5-hour or weekly limit, with the run-out time or when
                                      it resets (Pro: replies left at 90%)
                  alerts on | quiet | off | after <seconds> | test. Setup adds Claude Code's Stop
                  and Notification hooks for them; they run in the background.
                  alerts quiet   keeps the 70% and 90% alerts and your one free "Claude is back",
                                 and stops the daily line and Pro mentions
                  alerts off     stops ClaudeKit's alerts and its daily line, including the free
                                 "Claude is back" (it stays unused until you turn alerts on);
                                 the status line stays
  notify     Pro  "Claude is back": a desktop notification when your limit resets, even after
                  you've left the terminal, also for weekly resets. Setup's hook sets it by itself
                  when a limit stops Claude (not with alerts off); it waits in the background. Free gets it once, the
                  first time a limit stops Claude (not on the setup day). --cancel stops it,
                  --wait waits in this terminal instead, --test sends one now

YOUR CHATS
  Claude Code keeps every chat in ~/.claude/projects and deletes them after 30 days by default.
  These commands read those files; they never change them.
  search          every chat from the last 7 days that has all the words, with the matching lines
                  and how to reopen it (Pro: every chat, however old)
  map [chat]      a numbered outline: one line per prompt
  export          a chat from the last 7 days as Markdown (default) or --format txt; --out file.md,
                  or --out - to print it. Pro: any chat, --format json, --turns 3-5 or 2,4
  backup     Pro  one Markdown file per chat, by project, in ~/claudekit-backup; only new and
                  changed chats are written. --auto turns on a backup after every session,
                  --auto off turns it off
  fork       Pro  opens a copy of the chat in Claude Code (claude --resume <id> --fork-session),
                  so you can try another direction and keep the original. --print shows the command
  reference  Pro  saves the chat in ~/.claudekit/references; type @<path> in Claude Code to use
                  it as context in another chat (--out - prints it)
  brief           shows your last Handoff Brief for this folder; --path prints where it is;
                  --start (Pro) opens a new session from it; --to codex (Pro) carries on in
                  OpenAI's Codex CLI when Claude is out
  pins            this folder's pins (--all: every folder); pin "text" adds one by hand
  [chat] is the newest chat in this folder, or a session id (or its first 4+ characters), or
  words from its title.

TOKENS
  tokens [file]   words and estimated tokens of files or piped text (pbpaste | ${say} tokens).
                  The same estimator as the extension; Claude counts tokens its own way.

PRIVACY
  It reads the JSON Claude Code passes to the status line and Claude Code's chat files on your
  computer, and keeps usage numbers in ~/.claudekit/usage.json: readings for 8 days (percent used,
  reset times, when, the model family, short numbers standing for the session and prompt), one
  line a day for 90 days (peak 5-hour and weekly %, limit hits) and the weekly % at each of the
  last 6 weekly resets. No chat text. Plus what you save (pins, briefs, references) and your Pro key.
  where reads each chat's title, folder, git branch and answer token counts (and where Claude Code
  ran) from the chat files on your computer; none of it is sent. The daily line's hook reads two
  small ClaudeKit files and never the network.
  It sends anonymous usage counts: a random id for this terminal, the version, OS family and Node
  major version; per command its name, flag names (never values), exit code and duration; words
  like "pro_gate: notify"; and once a day whether limits show (a paid Claude plan), a limit hit and
  a usage band. Also where setup was started from, as one word like "site" or "extension"; a
  setup error as its step and kind (like "settings_perm"), never paths or messages; which of its
  own notices it has shown; and, if you choose to say, one word for why you removed it. Never your chats, prompts, code, file paths,
  project or repo names, or your key.
  The alerts read the hook's JSON and the end of that chat's file (when you sent the prompt), and
  keep short numbers and times in ~/.claudekit/alerts.json so they don't alert twice. The project
  name in an alert stays on your computer.
  Counts go out about once an hour from a command; the status line never waits on the network.
  Setups may appear on claudekit.app as "someone in <country> set it up", with no other detail.
  Nothing is sent before you've seen the notice once, and nothing at all after
  ${say} telemetry off, with DO_NOT_TRACK=1, or in CI.
  The Pro key is checked on your computer. The network is used to send those counts, to fetch or
  renew a key, and by pro to show the price. Once a day setup's copy asks npm for the newest
  version and updates itself, only to one that has been out 3 days and never a new major
  version (off: CLAUDEKIT_NO_UPDATE=1); nothing is sent to npm but that request.

ON CLAUDE.AI TOO
  The ClaudeKit extension shows your limits, forecasts and more right on claude.ai:
  https://claudekit.app/get?utm_source=terminal&utm_medium=docs`;
