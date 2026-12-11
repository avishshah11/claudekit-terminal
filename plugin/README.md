# ClaudeKit for Claude Code

Your Claude Code limits, alerts and chat history, set up with one command.

Install it from the Claude plugin directory (type `/plugin` in Claude Code, then Discover), then type `/claudekit:setup`. Claude runs ClaudeKit's setup for you (`npx -y claudekit-terminal@0.4.0 setup`, from npm) and shows what it changed. Your limits then show in Claude Code's status line after its next reply.

- **Know where you stand.** Your 5-hour and weekly limits, when each resets, what this prompt cost, a daily budget, and when you'll run out at your pace. The numbers come from Claude Code itself: ClaudeKit never reads your Claude login.
- **Get told, not surprised.** A desktop alert when Claude finishes or needs you, and at 70% and 90% of a limit, on macOS, Windows and Linux.
- **Never lose a chat.** Claude Code deletes chats after 30 days without a word. ClaudeKit warns you first, and lets you search, export and back them up as Markdown.

## Commands

| Type | What it does |
| --- | --- |
| `/claudekit:setup` | Sets ClaudeKit up: the status line, alerts and the `/ck-` commands. A status line you already have stays, with ClaudeKit's below it |
| `/claudekit:usage` | Your limits right now, with reset times and when you'll run out |
| `/claudekit:remove` | Undoes the setup and puts back a status line you had before |

Each one runs only when you type it. Setup needs Node.js 18 or newer.

## Privacy

ClaudeKit runs on your computer and reads only what Claude Code passes to its status line and hooks, plus Claude Code's chat files on your computer (for search, export and alerts). It sends anonymous usage counts to api.claudekit.app (never your chats, code, file paths or keys), and you can turn them off with `npx claudekit-terminal telemetry off` or `DO_NOT_TRACK=1`. Setup downloads ClaudeKit from npm (registry.npmjs.org), and its copy asks npm once a day for a newer version (off: `CLAUDEKIT_NO_UPDATE=1`). Full details: [claudekit.app/privacy](https://claudekit.app/privacy).

ClaudeKit is an independent project, not made by or affiliated with Anthropic.

Open source (MIT): [github.com/avishshah11/claudekit-terminal](https://github.com/avishshah11/claudekit-terminal). One Pro licence covers the terminal and the [ClaudeKit browser extension](https://claudekit.app/get?utm_source=claude-directory&utm_medium=plugin).
