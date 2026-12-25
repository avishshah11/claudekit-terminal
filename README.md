# ClaudeKit for the terminal

Your Claude Code limits, alerts and chat history in one free command.

```
Opus 5.5 · ctx 45% │ 5h 71% +3% · resets 3:10 PM · out ~2:40 PM │ week 41% · Thu 9:00 AM · ~13%/day
```

**In any terminal:**

```bash
npx claudekit-terminal setup
```

**Or in Claude Code, as a plugin** (Claude Code 2.1.275 or newer):

```
/plugin install claudekit --marketplace avishshah11/claudekit-terminal
```

Your limits show in Claude Code's status line after its first reply, on Claude Pro, Max or Ultra. Undo it all with `npx claudekit-terminal remove`.

- **Know where you stand.** Your 5-hour and weekly limits, when each resets, what this prompt cost, a daily budget, and when you'll run out at your pace. The numbers come from Claude Code itself: ClaudeKit never reads your Claude login.
- **Get told, not surprised.** A desktop alert when Claude finishes or needs you, and at 70% and 90% of a limit, on macOS, Windows and Linux.
- **Never lose a chat.** Claude Code deletes chats after 30 days without a word. ClaudeKit warns you first, and lets you search, export and back them up as Markdown.
- **Carry the work on.** `/ck-handoff` saves a Handoff Brief before a limit cuts you off, and `/ck-recall` brings what past chats said into this one.

Open source (MIT). No account, zero dependencies, Node.js 18 or newer. It's the terminal side of the [ClaudeKit browser extension](https://claudekit.app/get?utm_source=github&utm_medium=readme), and one Pro licence covers both.

Setup keeps its own copy in `~/.claudekit/app`, updates itself only to versions that have been on npm for 3 days (off: `CLAUDEKIT_NO_UPDATE=1`), and never reads your Claude login.

Sends anonymous usage counts (never your chats or code); turn them off with `npx claudekit-terminal telemetry off` or `DO_NOT_TRACK=1`. See [Privacy](#privacy).

## How it compares

| Tool | Best at | ClaudeKit |
| --- | --- | --- |
| ccusage | Cost reports from local logs, across many agent CLIs | Shows Claude's own limit %, reset times and run-out time in the status line, plus chat search and backup |
| ccstatusline | A highly customisable status line (it reads Claude's usage API with your Claude login) | Limits and forecasts without reading your login, plus alerts and your chat history |
| claude-hud | A plugin status line with tools, agents and todos | Limits, run-out time, daily budget and alerts, with search and backup of past chats |
| claude-mem | Memory for Claude across sessions | Search, export and backup of Claude Code's own chats, plus your limits and alerts in one setup |

Use them together if you like: `setup --chain` keeps your own status line and adds ClaudeKit's below it.

## Free and Pro

| Free | ClaudeKit Pro |
| --- | --- |
| The status line: model, context, 5-hour and weekly use with resets, what a prompt cost, the daily budget, the "use it" nudge, the near-limit hint | The run-out time from 20% used, and replies left (status line and `usage`) |
| The 5-hour and weekly run-out times once a limit is 70% used | The run-out times from 20% used |
| Desktop alerts when Claude finishes or needs you, and at 70% and 90% of a limit. "Claude is back" the first time a limit stops Claude | "Claude is back" every time: a notification when your limit resets, even after you've left the terminal. Set by itself when a limit stops Claude. Replies left in the 90% alert |
| `where`: your week by day, today, and the 3 chats that used the most. Once a day, at your first Claude Code session, yesterday's share of your week and where it's heading | `where` in full: every chat, each folder, branch and model, use outside Claude Code, and your last 4 weeks |
| A warning before Claude Code deletes your chats | `backup` (and `--auto`) to keep them |
| `search`, `export` and `/ck-recall` of chats from the last 7 days | `search`, `export` and `/ck-recall` of every chat, `export --format json` and `--turns` |
| `usage`, `week`, `map`, `tokens`, `pins`, `brief`, `prompts` and the prompt packs | `fork`, `reference`, `brief --start` and `brief --to codex` |
| `/ck-handoff`, `/ck-optimize`, `/ck-pin` and every `/ck-` prompt | Everything Pro in the browser extension, with the same licence |

- **Get Pro:** `claudekit-terminal pro` shows the price and opens a checkout in your browser. The key arrives by itself; if you close the terminal first, run `claudekit-terminal pro check` later. Add `monthly` for monthly.
- **Already have Pro in the extension?** Open its popup, choose "Use Pro in your terminal", copy the command, and run it: `npx claudekit-terminal setup --key <key>` sets everything up and turns Pro on in one go (already set up? it just turns Pro on). A trial key works too.
- **On a team plan?** Run `claudekit-terminal activate CK-TEAM-XXXX-XXXX-XXXX` with the code your team's admin sent you.
- Keys are checked on your computer and renew by themselves while your Pro does. `claudekit-terminal license` shows what you have.
- **Used ClaudeKit in the terminal before 0.3.0?** Everything stays free for you until Jan 31, 2027.

## Setup commands

```bash
npx claudekit-terminal setup                                      # status line, alerts and /ck- commands
npx claudekit-terminal setup --key <key>                          # the same, and Pro on with a key from the ClaudeKit popup
npx claudekit-terminal setup --packs developers,agents,marketing  # more prompt packs
npx claudekit-terminal setup --no-packs                           # only the ClaudeKit commands
npx claudekit-terminal setup --auto-backup                        # back up chats after every session (Pro)
npx claudekit-terminal setup --chain                              # keep your own status line, ClaudeKit's below it
npx claudekit-terminal setup --force                              # replace a status line you already have
npx claudekit-terminal setup --no-alert                           # without alerts or their hooks
npx claudekit-terminal remove                                     # undo it all, your old status line comes back
```

Setup keeps its own copy in `~/.claudekit/app` (fast, no global install), saves your old settings as `settings.json.claudekit-backup`, and never touches a `ck-` command you made yourself.

**As a Claude Code plugin** (Claude Code 2.1.275 or newer): `/plugin install claudekit --marketplace avishshah11/claudekit-terminal`. It sets ClaudeKit up the first time Claude Code starts with it, keeping a status line you already have (ClaudeKit's goes below it), and says what it did. If you later run `remove`, the plugin won't set it up again; `/plugin uninstall claudekit` takes the plugin out too.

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
| `out ~Thu 4 PM` | When your weekly limit runs out at your pace this week: from 70% used, or from 20% with Pro. `~78% at reset` if it won't |
| `use it: resets in 10h` | In the last day before the weekly reset with 25% or more left: unused limit doesn't roll over |
| `spend 63% of $500` | A spend limit, when your plan has one |
| `near limit: /ck-handoff` | At 90%: save your context before you're cut off |
| `alert on (free once)` | At a limit: your one free "Claude is back" is set (with Pro: `alert on`). Once it's used, a free line may say `alert: claudekit-terminal pro` here, once a week at most. These drop first when the window is narrow |
| `Claude Code deletes 2 chats ≤3d` | Claude Code deletes chats older than `cleanupPeriodDays` (30 days by default) without a word. This says when some are due within 3 days and aren't in your backup, for an hour, once a day at most. `usage` says it too, once a day |

Limits show for Claude Pro, Max and Ultra plans, after the first reply in a session. With an API key, or on a Team or Enterprise seat, Claude Code passes no limits, so you see the model and context only.

**Layouts** (`claudekit-terminal line <name>`):

- `compact` (the default): everything that fits your window. Parts drop from the right as it narrows, so the line never wraps; your limits always stay.
- `full`: everything, even if it wraps to a second row.
- `limits`: only your 5-hour and weekly limits.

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
- `where`: where your week went: by day, today (with your daily budget), and the chats that used the most, with their folders. With Pro: every chat, each folder, branch and model, use outside Claude Code, and your last 4 weeks. If you run `claude -p`, it also shows this week's tokens from interactive sessions and from `claude -p`, from the chat files on this computer (Claude Code doesn't show `claude -p` in your limit %, so ClaudeKit can't either). Every number is ClaudeKit's estimate from Claude Code's own usage numbers, in whole percents; use outside Claude Code counts toward the same week.
- **Since yesterday** (free): once a day, at your first Claude Code session, one line from ClaudeKit: yesterday's share of your week, the % used, and your daily budget or when it runs out at your pace (from 70% used; from 20% with Pro), plus the chats Claude Code is about to delete. It's shown to you, not to Claude. Not on the day you set up. `alerts quiet` turns it off.
- `alerts`: desktop alerts on macOS, Windows and Linux (`notify-send`), free. "Claude finished" with the project name, for replies that take 30 seconds or more (`alerts after <seconds>` changes it; 0 for every reply). "Claude needs you" when Claude asks for a permission or an answer, or has waited a minute for you. And at 70% and 90% of your 5-hour or weekly limit, with when you'll run out or when it resets. `alerts quiet` keeps the 70% and 90% alerts and your one free "Claude is back", and stops the finished and needs-you alerts, the daily line and Pro mentions until you turn them back on (`alerts on`). `alerts off` stops ClaudeKit's alerts and its daily line, including the free "Claude is back" (it stays unused until you turn alerts on); the status line stays. `alerts test` sends one now.
- `line`: the status line's layout: `compact`, `full` or `limits`.
- `notify` (Pro): "Claude is back", a desktop notification when your limit resets, even after you've left the terminal; weekly resets too. Free gets it once: the first time a limit stops Claude (not on the day you set up), when ClaudeKit knows the reset time. Setup adds a Claude Code hook that sets it by itself when a limit stops Claude (not with `alerts off`), and it waits in the background, so you can close the terminal. If your computer was asleep at the reset, it comes within about 5 minutes of waking; after a restart, the next time Claude Code shows the status line. `--cancel` stops it, `--wait` waits in this terminal instead, `--test` sends one now.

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
- It keeps a few usage numbers in `~/.claudekit/usage.json`: readings for 8 days (percent used, reset times, when each reading was taken, the model family, and short numbers standing for the session and prompt), one line per day for 90 days (that day's peak 5-hour and weekly %, and its limit hits), and the weekly % at each of the last 6 weekly resets. No chat text.
- `where` reads, from Claude Code's chat files on your computer, each chat's title, folder and git branch, and the token counts of its answers with where Claude Code ran (a terminal or `claude -p`). None of it is sent anywhere. The daily line's Claude Code hook reads two small ClaudeKit files and never the network. It also keeps what you save (pins, briefs, references) and your Pro key.
- **Anonymous usage counts.** It sends a random id for this terminal, the version, your OS family (macOS, Windows, Linux) and Node.js major version. For each command it sends the name, the names of the flags used (never their values), the exit code and how long it took. It also sends words like `pro_gate: notify` or `key_activated: paid`, and whether a key came from the extension. Once a day it sends whether your limits show (a paid Claude plan), whether you hit a limit, and a usage band. It never sends your chats, prompts, code, file paths, project or repo names, or your key. Counts go out about once an hour from a command you run; the status line never waits on the network. The server keeps the country Cloudflare reports, not your IP address.
- It also sends where setup was started from, as one word like `site` or `extension`; a setup error as its step and kind, like `settings_perm`, never paths or messages; which of its own notices it has shown; and, if you choose to say, one word for why you removed it.
- The alerts read the hook's JSON from Claude Code and the end of that chat's file (to see when you sent the prompt). They keep short numbers and times in `~/.claudekit/alerts.json` so they don't alert twice. The project name in an alert stays on your computer.
- Setups may appear on claudekit.app as "someone in <country> set it up", with no other detail. Weekly totals show there only once they're 50 or more.
- Nothing is sent before you've seen the notice once in a command, so the status line alone never sends anything. Nothing at all is sent after `claudekit-terminal telemetry off`, with `DO_NOT_TRACK=1`, or in CI.
- The Pro key is checked on your computer. The network is used to send those counts, to fetch or renew a key, and by `pro` to show the price. Once a day setup's copy asks npm which versions exist and updates itself, but only to a version that has been on npm for 3 days, never a new major version or a pre-release (npx checks its integrity); turn that off with `CLAUDEKIT_NO_UPDATE=1`.
- The status line never shows ads.
- `claudekit-terminal remove --all` deletes `~/.claudekit`, which holds the numbers, this terminal's id and your key. Backups you made stay where you put them.

## Moving from claudekit-statusline

This package replaces `claudekit-statusline`. Run `npx claudekit-terminal setup` and it swaps the old status line for the new one.

## License

MIT
