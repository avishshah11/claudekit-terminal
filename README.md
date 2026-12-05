# ClaudeKit for the terminal

Your Claude limits, chats and prompts in the terminal. One command sets it up.

```
Opus 5.5 · ctx 45% │ 5h 62% +3% · resets 3:10 PM · out ~2:40 PM · ~6 replies left │ week 41% · Thu 9:00 AM · ~13%/day
```

```bash
npx claudekit-terminal setup
```

That's it. Open Claude Code: your limits show after its first reply. Undo it all with `npx claudekit-terminal remove`.

Open source (MIT) on [GitHub](https://github.com/avishshah11/claudekit-terminal). No account, zero dependencies, Node.js 18 or newer. It's the terminal side of the [ClaudeKit browser extension](https://claudekit.app/get?utm_source=terminal&utm_medium=readme), with the same features wherever a terminal can. Seeing your limits is free; acting on them is **ClaudeKit Pro**, one licence for the terminal and the browser.

Sends anonymous usage counts (never your chats or code); turn it off with `claudekit-terminal telemetry off` or `DO_NOT_TRACK=1`. The Pro licence is checked offline. It updates itself from npm, taking a new version only after it has been out 3 days (off: `CLAUDEKIT_NO_UPDATE=1`).

## Free and Pro

| Free | ClaudeKit Pro |
| --- | --- |
| The status line: model, context, 5-hour and weekly use with resets, what a prompt cost, the daily budget, the "use it" nudge, the near-limit hint | The run-out time from 20% used, and replies left (status line and `usage`) |
| The run-out time once a limit is 70% used | "Claude is back": a notification the moment your limit resets, set by itself when a limit stops Claude, even with the terminal closed |
| A warning before Claude Code deletes your chats | `backup` (and `--auto`) to keep them |
| `search`, `export` and `/ck-recall` of chats from the last 7 days | `search`, `export` and `/ck-recall` of every chat, `export --format json` and `--turns` |
| `usage`, `week`, `map`, `tokens`, `pins`, `brief`, `prompts` and the prompt packs | `fork`, `reference`, `brief --start` and `brief --to codex` |
| `/ck-handoff`, `/ck-optimize`, `/ck-pin` and every `/ck-` prompt | Everything Pro in the browser extension, with the same licence |

- **Get Pro:** `claudekit-terminal pro` shows the price and opens a checkout in your browser. The key arrives by itself; if you close the terminal first, run `claudekit-terminal pro check` later. Add `monthly` for monthly.
- **Already have Pro in the extension?** Open its popup, choose "Use Pro in your terminal", copy the key, then run `claudekit-terminal activate <key>`. A trial key works too.
- **On a team plan?** Run `claudekit-terminal activate CK-TEAM-XXXX-XXXX-XXXX` with the code your team's admin sent you.
- Keys are checked on your computer and renew by themselves while your Pro does. `claudekit-terminal license` shows what you have.
- **Used ClaudeKit in the terminal before 0.3.0?** Everything stays free for you until Jan 31, 2027.

## Setup commands

```bash
npx claudekit-terminal setup                                      # status line + /ck- commands
npx claudekit-terminal setup --packs developers,agents,marketing  # more prompt packs
npx claudekit-terminal setup --no-packs                           # only the ClaudeKit commands
npx claudekit-terminal setup --auto-backup                        # back up chats after every session (Pro)
npx claudekit-terminal setup --chain                              # keep your own status line, ClaudeKit's below it
npx claudekit-terminal setup --force                              # replace a status line you already have
npx claudekit-terminal setup --no-alert                           # without the "Claude is back" hook
npx claudekit-terminal remove                                     # undo it all, your old status line comes back
```

Setup keeps its own copy in `~/.claudekit/app` (fast, no global install), saves your old settings as `settings.json.claudekit-backup`, and never touches a `ck-` command you made yourself.

## The status line

| Part | What it means |
| --- | --- |
| `ctx 45%` | How full this chat's context window is |
| `5h 62%` | Your 5-hour session limit used: green, yellow from 70%, red from 90% |
| `+3%` | What your current prompt has cost of the session so far |
| `resets 3:10 PM` | When the session resets, in your time. At 100% it says `back 3:10 PM` |
| `out ~2:40 PM` | When you run out at your pace over the last hour: from 70% used, or from 20% with Pro |
| `~6 replies left` | Pro: about how many prompts are left at your pace on this model (from 50% used) |
| `week 41% · Thu 9:00 AM · ~13%/day` | Your weekly limit, when it resets, and a daily budget |
| `use it: resets in 10h` | In the last day before the weekly reset with 25% or more left: unused limit doesn't roll over |
| `spend 63% of $500` | A spend limit, when your plan has one |
| `near limit: /ck-handoff` | At 90%: save your context before you're cut off |
| `Claude Code deletes 2 chats ≤3d` | Claude Code deletes chats older than `cleanupPeriodDays` (30 days by default) without a word. This says when some are due within 3 days and aren't in your backup, for an hour, once a day at most. `usage` says it too, once a day |

Limits show for Claude Pro, Max and Ultra plans, after the first reply in a session. With an API key you see the model and context only.

Options: `--no-color` (or `NO_COLOR`), and `--no-history` (or `CLAUDEKIT_NO_HISTORY=1`) to keep no numbers. Without the numbers, the forecast, prompt cost and replies left can't be worked out.

## Commands in Claude Code

| Type | What it does |
| --- | --- |
| `/ck-handoff` | A Handoff Brief: goal, decisions, done, what's left, key facts and files, saved in `~/.claudekit/briefs`. Continue later with `claudekit-terminal brief --start` |
| `/ck-optimize <draft>` | Rewrites a draft prompt for a clearer result and shows the token change |
| `/ck-pin [text]` | Pins your last answer's key point, or what you name, for this folder |
| `/ck-recall <words>` | Brings what your past chats said about something into this chat, so Claude can use it. Chats from the last 7 days; with Pro, every chat |
| Limit Saver | `/ck-compress-and-restart`, `/ck-plan-before-building`, `/ck-short-answers-mode`, `/ck-only-what-changed` make your limit last longer |
| Prompt packs | The extension's free packs as commands, such as `/ck-review-a-diff`, `/ck-find-the-root-cause` and `/ck-tests-first`. Add more with `claudekit-terminal prompts pack agents` or `marketing` |
| Your prompts | `claudekit-terminal prompts add "Weekly report" "Summarize…"` gives you `/ck-weekly-report` |

## Commands in your terminal

Run them as `claudekit-terminal <command>` (or `npx claudekit-terminal <command>`).

**Your limits**

- `usage`: every limit with bars and reset times, what your last prompt and this chat cost, cost per model, days without a limit, and when you'll run out once a limit is 70% used. With Pro, the run-out time shows from 20%, plus replies left.
- `week`: your Claude week, with weekly % used, busiest day, days active, limit hits, and a by-day chart.
- `notify` (Pro): a desktop notification the moment Claude is back after a limit, weekly resets too (macOS and Linux; Windows not yet tested). Setup adds a Claude Code hook that sets it by itself when a limit stops Claude, and it waits in the background, so you can close the terminal. If your computer was asleep at the reset, it comes within about 5 minutes of waking; after a restart, the next time Claude Code shows the status line. `--cancel` stops it, `--wait` waits in this terminal instead, `--test` sends one now.

**Your chats.** Claude Code keeps every chat in `~/.claude/projects` and deletes them after 30 days by default. These commands read those files and never change them.

- `search <words>`: chats from the last 7 days with all the words, the matching lines, and how to reopen each. With Pro, every chat however old.
- `recall <words>`: the same search, written for Claude: the matching prompts and replies. `/ck-recall` runs it inside Claude Code.
- `map [chat]`: a numbered outline of a chat, one line per prompt.
- `export [chat]`: a chat from the last 7 days as Markdown (default) or `--format txt`; `--out file.md`, or `--out -` to print. With Pro: any chat, `--format json`, and `--turns 3-5` (or `2,4`) for some prompts.
- `backup [folder]` (Pro): one Markdown file per chat, by project, in `~/claudekit-backup`, writing only new and changed chats. `--auto` backs up after every session; `--auto off` stops it.
- `fork [chat]` (Pro): opens a copy of a chat in Claude Code to try another direction, keeping the original.
- `reference [chat]` (Pro): saves a chat in `~/.claudekit/references`. Type `@<path>` in Claude Code to use it as context in another chat.
- `brief`: your last Handoff Brief for this folder. `--start` (Pro) opens a new session from it; `--to codex` (Pro) carries on in OpenAI's Codex CLI when Claude is out.
- `pins`: this folder's pins (`--all` for every folder). `pin "text"` adds one.

`[chat]` is the newest chat in this folder, a session id (or its first 4+ characters), or words from its title.

**Prompts and tokens**

- `prompts`: your `/ck-` commands, with `add`, `remove`, `show`, `packs` and `pack <name>`.
- `tokens [file]`: words and estimated tokens of files or piped text (`pbpaste | claudekit-terminal tokens`).

`docs` prints all of this; `help` prints the short list.

## Privacy

- It reads the JSON Claude Code passes to the status line, and Claude Code's chat files on your computer when you run a chat command.
- It keeps a few usage numbers in `~/.claudekit/usage.json`: readings for 8 days (percent used, reset times, when each reading was taken, the model family, and short numbers standing for the session and prompt), and one line per day for 90 days (that day's peak 5-hour and weekly %, and its limit hits). No chat text. It also keeps what you save (pins, briefs, references) and your Pro key.
- **Anonymous usage counts.** It sends a random id for this terminal, the version, your OS family (macOS, Windows, Linux) and Node.js major version. For each command it sends the name, the names of the flags used (never their values), the exit code and how long it took. It also sends words like `pro_gate: notify` or `key_activated: paid`, and whether a key came from the extension. Once a day it sends whether your limits show (a paid Claude plan), whether you hit a limit, and a usage band. It never sends your chats, prompts, code, file paths, project or repo names, or your key. Counts go out about once an hour from a command you run; the status line never waits on the network. The server keeps the country Cloudflare reports, not your IP address.
- Setups may appear on claudekit.app as "someone in <country> set it up", with no other detail. Weekly totals show there only once they're 50 or more.
- Nothing is sent before you've seen the notice once in a command, so the status line alone never sends anything. Nothing at all is sent after `claudekit-terminal telemetry off`, with `DO_NOT_TRACK=1`, or in CI.
- The Pro key is checked on your computer. The network is used to send those counts, to fetch or renew a key, and by `pro` to show the price. Once a day setup's copy asks npm which versions exist and updates itself, but only to a version that has been on npm for 3 days, never a new major version or a pre-release (npx checks its integrity); turn that off with `CLAUDEKIT_NO_UPDATE=1`.
- The status line never shows ads.
- `claudekit-terminal remove --all` deletes `~/.claudekit`, which holds the numbers, this terminal's id and your key. Backups you made stay where you put them.

## Moving from claudekit-statusline

This package replaces `claudekit-statusline`. Run `npx claudekit-terminal setup` and it swaps the old status line for the new one.

## License

MIT
