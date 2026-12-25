import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { NAME, PRODUCT } from '../lib/name.ts';
import { binDir, homeDir, tilde } from '../lib/paths.ts';

/**
 * What `herdr-plugin.toml` runs. `setup` puts ohmywired where its install guide does, not in herdr's copy, which goes
 * away at the next update. `agents` and `inbox` show that command in a popup, and `open <popup>` opens one.
 */

const PLUGIN = 'ohmywired.omw';
const REPOSITORY = 'https://github.com/ohmywired/omw.git';

function run(command: string, args: string[], cwd?: string): number {
  const { status, error } = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (error) throw error;
  return status ?? 1;
}

/** The installed command: on the PATH, or where the installer puts it. */
function installed(): string | null {
  const launcher = join(binDir(), process.platform === 'win32' ? `${NAME}.cmd` : NAME);
  return Bun.which(NAME) ?? (existsSync(launcher) ? launcher : null);
}

function setup(): number {
  const folder = join(homeDir(), `.${PRODUCT}`);
  if (!existsSync(folder)) {
    const already = installed();
    if (already) {
      console.log(`${PRODUCT} is already here: ${tilde(already)}`);
      return 0;
    }
    return run('git', ['clone', '--quiet', REPOSITORY, folder]) || run(process.execPath, ['install'], folder);
  }
  return run('git', ['pull', '--quiet', '--ff-only'], folder) || run(process.execPath, ['install'], folder);
}

/** Shows what a command prints until a key is pressed: herdr closes the popup when this ends. */
async function show(command: string): Promise<number> {
  const omw = installed();
  if (omw) run(omw, [command]);
  else console.log(`${PRODUCT} is not installed. Install the plugin again, or see https://ohmywired.com/docs`);
  console.log('\nPress any key to close.');
  process.stdin.setRawMode(true);
  await new Promise((resolve) => process.stdin.once('data', resolve));
  process.stdin.pause();
  return 0;
}

async function main([name, popup]: string[]): Promise<number> {
  if (name === 'setup') return setup();
  if (name === 'agents' || name === 'inbox') return show(name);
  if (name === 'open' && popup) return run(process.env.HERDR_BIN_PATH ?? 'herdr', ['plugin', 'pane', 'open', '--plugin', PLUGIN, '--entrypoint', popup]);
  throw new Error(`No "${name}" in the herdr plugin.`);
}

process.exitCode = await main(process.argv.slice(2));
