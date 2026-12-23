import { LAUNCHED } from '../codex/launch.ts';
import { type Command } from '../lib/command.ts';
import { workspaceLabel } from '../lib/herdr.ts';
import { runHook, type HookInput } from '../lib/hooks.ts';
import { NAME } from '../lib/name.ts';
import { loadPluginsFor } from '../lib/plugins.ts';
import { commandLine, inHerdrPane, nearestAncestor, processOf } from '../lib/processes.ts';
import { registryPath } from '../lib/registry.ts';
import { inboxRoot } from '../lib/spool.ts';

const USAGE = 'codex';

export const hook: Command = {
  name: 'hook',
  summary: "Run by Codex's hooks (install --codex), not by hand",
  usage: USAGE,
  async run(args) {
    if (args.length !== 1 || args[0] !== 'codex') {
      console.error(`Usage: ${NAME} hook ${USAGE}`);
      return 1;
    }
    // `codex` (launch.ts) runs this one's inbox.
    if (process.env[LAUNCHED]) return 0;
    const input = JSON.parse(await Bun.stdin.text()) as HookInput;
    const pid = nearestAncestor('codex');
    if (!pid) throw new Error('no codex process runs this.');
    const output = await runHook(input, {
      env: process.env,
      folder: process.cwd(),
      root: inboxRoot(),
      registry: registryPath(),
      workspaceLabel,
      pid,
      shared: /\bapp-server\b/.test(commandLine(pid)),
      // One with no terminal of its own was started by a program, not by a person in the pane.
      inPane: () => (process.platform === 'win32' || processOf(pid)?.terminal !== '') && inHerdrPane(pid),
      plugins: (folder) => loadPluginsFor(folder),
    });
    if (output) console.log(JSON.stringify(output));
    return 0;
  },
};
