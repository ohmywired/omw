import { launch } from '../codex/launch.ts';
import { type Command } from '../lib/command.ts';

export const codex: Command = {
  name: 'codex',
  summary: 'Runs Codex with the whole inbox: messages wait while you type, and plugins run. Takes what codex takes',
  usage: "[codex's own arguments]",
  run: launch,
};
