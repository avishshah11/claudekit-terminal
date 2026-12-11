---
name: setup
description: Set up ClaudeKit in Claude Code. Your 5-hour and weekly limits, reset times and run-out time in the status line, desktop alerts when Claude finishes or a limit nears, and the /ck- commands.
disable-model-invocation: true
---

Set up ClaudeKit for the terminal for me. Run this one command with the Bash tool, then show me its output as printed:

```bash
npx -y claudekit-terminal@0.4.0 setup --ref plugin --chain
```

- It needs Node.js 18 or newer. If the command isn't found, tell me to install Node.js from nodejs.org, and stop.
- The --chain option keeps a status line I already have and adds ClaudeKit's below it.
- Don't change any files yourself. The command does all of it, and /claudekit:remove undoes it.

When it's done, tell me in one line: my limits show in the status line after Claude's next reply, and the /ck- commands and alerts start with my next Claude Code session.
