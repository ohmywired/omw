import { runBridge } from '../claude/bridge.ts';
import { type Command } from '../lib/command.ts';
import { NAME } from '../lib/name.ts';

const USAGE = 'claude';

export const bridge: Command = {
  name: 'bridge',
  summary: "Run by Claude Code's mod (install --claude), not by hand",
  usage: USAGE,
  async run(args) {
    if (args.length !== 1 || args[0] !== 'claude') {
      console.error(`Usage: ${NAME} bridge ${USAGE}`);
      return 1;
    }
    await runBridge(process.stdin, process.stdout);
    return 0;
  },
};
