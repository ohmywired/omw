import { type Command } from '../lib/command.ts';
import { workspaceLabel } from '../lib/herdr.ts';
import { runHook, waitForMessages, type HookHarness, type HookInput } from '../lib/hooks.ts';
import { NAME } from '../lib/name.ts';
import { loadPluginsFor } from '../lib/plugins.ts';
import { commandLine, inHerdrPane, nearestAncestor, processOf } from '../lib/processes.ts';
import { registryPath } from '../lib/registry.ts';
import { inboxRoot } from '../lib/spool.ts';

const USAGE = 'codex | claude [wait]';

export const hook: Command = {
  name: 'hook',
  summary: "Run by Codex's and Claude Code's hooks (install --codex, --claude), not by hand",
  usage: USAGE,
  async run(args) {
    const [harness, wait] = args;
    if ((harness !== 'codex' && harness !== 'claude') || args.length > 2 || (wait !== undefined && (wait !== 'wait' || harness !== 'claude'))) {
      console.error(`Usage: ${NAME} hook ${USAGE}`);
      return 1;
    }
    return answer(harness, wait !== undefined);
  },
};

async function answer(harness: HookHarness, wait: boolean): Promise<number> {
  const input = JSON.parse(await Bun.stdin.text()) as HookInput;
  const pid = nearestAncestor(harness);
  if (!pid) throw new Error(`no ${harness} process runs this.`);
  const root = inboxRoot();
  const registry = registryPath();
  // One with no terminal of its own was started by a program, not by a person in the pane.
  const inPane = () => (process.platform === 'win32' || processOf(pid)?.terminal !== '') && inHerdrPane(pid);
  if (wait) {
    const text = await waitForMessages(harness, input, { env: process.env, inPane, root, registry, pid });
    if (text === null) return 0;
    // Claude Code wakes on exit code 2, and reads stderr.
    console.error(text);
    return 2;
  }
  const output = await runHook(harness, input, {
    env: process.env,
    folder: process.cwd(),
    root,
    registry,
    workspaceLabel,
    pid,
    shared: harness === 'codex' && /\bapp-server\b/.test(commandLine(pid)),
    inPane,
    plugins: (folder) => loadPluginsFor(folder),
  });
  if (output) console.log(JSON.stringify(output));
  return 0;
}
