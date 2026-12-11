---
name: remove
description: Undo ClaudeKit's setup. Takes out its status line, alerts and /ck- commands, and puts back a status line you had before.
disable-model-invocation: true
---

Remove ClaudeKit's setup for me. Run this command with the Bash tool, then show me its output as printed:

```bash
npx -y claudekit-terminal@0.4.0 remove
```

Then tell me two things in one line each:
- To also delete what ClaudeKit keeps on this computer (usage numbers, pins, briefs), run the same command with --all.
- To take out this plugin too: /plugin uninstall claudekit
