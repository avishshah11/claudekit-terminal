#!/usr/bin/env node
// ClaudeKit for the terminal. With no command and JSON piped in (that's how Claude Code runs a
// status line), it prints the status line and always exits 0 so it can never break Claude Code.
// Every other command: `claudekit-terminal help`.

import { FALLBACK } from '../lib/statusline.js';

const argv = process.argv.slice(2);
const first = argv[0];
const isStatusLine = first === 'statusline' || ((!first || first.startsWith('--')) && !process.stdin.isTTY && !['--help', '-h', '--version', '-v'].includes(first));

if (isStatusLine) {
  runStatusLine();
} else {
  const { run } = await import('../lib/cli.js');
  process.exitCode = await run(argv);
}

function runStatusLine() {
  const STDIN_TIMEOUT_MS = 1000;
  let finished = false;
  const flags = first === 'statusline' ? argv.slice(1) : argv;

  async function finish(raw) {
    if (finished) return;
    finished = true;
    let line = FALLBACK;
    try {
      const [{ statusLineFor, defaultIo }] = await Promise.all([import('../lib/cli.js')]);
      line = statusLineFor(raw, flags, defaultIo());
    } catch {
      line = FALLBACK;
    }
    try {
      process.stdout.write(`${line}\n`, () => process.exit(0));
    } catch {
      process.exit(0);
    }
  }

  process.on('uncaughtException', () => (finished ? process.exit(0) : finish('')));
  process.stdout.on('error', () => process.exit(0));

  if (process.stdin.isTTY) {
    finish('');
    return;
  }
  const chunks = [];
  const done = () => finish(chunks.join(''));
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('end', done);
  process.stdin.on('error', done);
  // Never hang if stdin stays open.
  setTimeout(done, STDIN_TIMEOUT_MS).unref();
}
