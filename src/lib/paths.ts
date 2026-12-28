import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { envVar, NAME } from './name.ts';

/** This checkout, found from this file (src/lib). */
export const ROOT = join(import.meta.dirname, '..', '..');
/** The command's entry point, which the launcher runs. */
export const ENTRY = join(ROOT, 'src', 'cli.ts');
/** The omp extension that gives each agent its inbox. */
export const EXTENSION = join(ROOT, 'src', 'omp', 'extension.ts');
/** The same for Pi. */
export const PI_EXTENSION = join(ROOT, 'src', 'pi', 'extension.ts');
/** The mod install gives Claude Code. */
export const CLAUDE_MOD = join(ROOT, 'src', 'claude', 'mod');
/** The server and TUI plugin parts install gives OpenCode. */
export const OPENCODE_SERVER = join(ROOT, 'src', 'opencode', 'server.ts');
export const OPENCODE_TUI = join(ROOT, 'src', 'opencode', 'tui.ts');
/** The skills install gives each harness: a folder each, holding its SKILL.md. */
export const SKILLS = join(ROOT, 'docs', 'skills');

/** A variable of ours, empty counted as unset. */
function own(key: string): string | undefined {
  return process.env[envVar(key)] || undefined;
}

let accountHome: string | undefined;

/**
 * The owner's home folder, from the system's user database: never `HOME` or `XDG_*`, which an agent's shell changes for
 * its own work (a test of another program) and keeps for its later commands. Every process on the machine must find the
 * same registry and the same machine plugins, whatever its shell exported. `OMW_HOME` moves it (the tests). Windows
 * has no such database a process reads cheaply: there, the profile folder.
 */
export function homeDir(): string {
  return own('HOME') ?? (accountHome ??= process.platform === 'win32' ? homedir() : homeOfUser(process.getuid!()));
}

/** A user's home folder: the next to last field of its passwd entry (Linux: /etc/passwd, then getent; macOS: `id -P`). */
export function homeOfUser(uid: number, platform: NodeJS.Platform = process.platform): string {
  const entry = platform === 'darwin' ? run('id', ['-P', String(uid)]) : passwdEntry(uid);
  const fields = entry?.split(':');
  const home = fields && fields.length >= 7 ? fields[fields.length - 2] : undefined;
  if (!home) throw new Error(`No passwd home directory for uid ${uid}: set ${envVar('HOME')}.`);
  return home;
}

/** The passwd entry of `uid`: from /etc/passwd, else through getent (users from LDAP, systemd-homed). */
function passwdEntry(uid: number): string | undefined {
  const field = `:${uid}:`;
  let passwd = '';
  try {
    passwd = readFileSync('/etc/passwd', 'utf8');
  } catch {}
  for (const line of passwd.split('\n')) {
    // name:password:uid:...: the uid is the third field.
    const afterName = line.indexOf(':');
    const afterPassword = line.indexOf(':', afterName + 1);
    if (afterPassword > 0 && line.startsWith(field, afterPassword)) return line;
  }
  return run('getent', ['passwd', String(uid)]);
}

/** A command's first line of output; undefined when it fails or prints nothing. */
function run(command: string, args: string[]): string | undefined {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.split('\n')[0] || undefined : undefined;
}

/** What is kept between runs (the agents' registry, their inboxes): `~/.local/state/<name>`, or `OMW_STATE_DIR`. */
export function stateDir(): string {
  return own('STATE_DIR') ?? join(homeDir(), '.local', 'state', NAME);
}

/**
 * Where the installer puts the launcher: ~/.local/bin; on Windows, Bun's own bin folder (`%USERPROFILE%\.bun\bin`),
 * which Bun's installer puts on the PATH.
 */
export function binDir(platform: NodeJS.Platform = process.platform): string {
  if (own('BIN_DIR')) return own('BIN_DIR')!;
  if (platform === 'win32') return join(process.env.BUN_INSTALL || join(homeDir(), '.bun'), 'bin');
  return join(homeDir(), '.local', 'bin');
}

/** omp's own folder (its `extensions/` and `skills/`): ~/.omp/agent, unless PI_CODING_AGENT_DIR moves it. */
export function ompAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homeDir(), '.omp', 'agent');
}

/** Pi's own folder: ~/.pi/agent. Never PI_CODING_AGENT_DIR, which omp reads too: one value cannot place both. */
export function piAgentDir(): string {
  return join(homeDir(), '.pi', 'agent');
}

/** Codex's own folder: ~/.codex, unless CODEX_HOME moves it. */
export function codexDir(): string {
  return process.env.CODEX_HOME || join(homeDir(), '.codex');
}

/** Claude Code's own folder: ~/.claude, unless CLAUDE_CONFIG_DIR moves it. */
export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homeDir(), '.claude');
}

/** OpenCode's own folder: ~/.config/opencode, unless OPENCODE_CONFIG_DIR moves it. */
export function opencodeDir(): string {
  return process.env.OPENCODE_CONFIG_DIR || join(homeDir(), '.config', 'opencode');
}

/** A path as a person reads it: the home folder as `~`. */
export function tilde(path: string): string {
  const home = homeDir();
  return path === home ? '~' : path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}

/** Whether `folder` is `prefix` or inside it, on a folder's boundary (Windows: any separator, any case). */
export function within(folder: string, prefix: string): boolean {
  const rel = relative(prefix, folder);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
