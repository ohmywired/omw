import { readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { InboxContext, InboxPi } from '../omp/extension.ts';
import { NAME } from './name.ts';
import { homeDir } from './paths.ts';
import type { AgentEntry, Given } from './registry.ts';
import type { Message } from './spool.ts';

/**
 * Plugins: what a folder adds to the agents spawned in it or below it. Each is a module in `.agents/<name>/plugins/`
 * (`.ts` or `.js`) of the agent's folder or any folder above it, nearest first, then of the home folder: the owner's
 * machine-wide plugins sit in `~/.agents/<name>/plugins/` and apply to every agent, wherever it runs; a project's sit
 * in its own root. Nothing is configured centrally: an agent is spawned in the folder it works on, and that folder says
 * what applies to it. Loaded once per process.
 *
 * A plugin's default export is a Plugin. Every hook is optional.
 */

/** What a group's rules may set; a group no plugin names is flat and open. */
export interface GroupRules {
  /** Only the owner adds or removes its members, and its members join no group by themselves. */
  closed?: boolean;
  /** Who may message whom by role; none: anyone to anyone. */
  policy?: Policy;
  /** What a shell's message (not an agent's) gets: delivered marked unverified (the default), or refused. */
  unverified?: 'deliver' | 'refuse';
  /** Text that goes in each member's system prompt. */
  context?: string;
}

/**
 * Who may message whom by role. A sender is the role of the agent sending (`unregistered` for one with none),
 * `automation`, or unverified (a shell); a recipient is the agent's role, or `unregistered`.
 */
export interface Policy {
  /** What happens to a message from an unverified sender. */
  unverified: 'refuse' | 'deliver';
  /** For each sender's role, the recipients' roles it may message. */
  routes: Record<string, string[]>;
}

/** An agent starting in a herdr pane, as the start hooks see it. */
export interface StartInfo {
  /** `omp`, `pi`, `claude`, `codex` or `opencode`. */
  harness: string;
  /** The folder it was spawned in. */
  folder: string;
  env: NodeJS.ProcessEnv;
  /** Its herdr pane, that session's socket, and its herdr space (HERDR_WORKSPACE_ID). */
  pane: string;
  socket: string | null;
  workspace: string | null;
  /** The label of its herdr space, asked of herdr (once): to keep agents out of a private space. */
  spaceLabel(): Promise<string | undefined>;
}

/** What the inbox hands a plugin's extension hook, for one agent. */
export interface PluginInbox {
  agent: AgentEntry;
  /** A message wrapped in this session's envelope, as the inbox delivers it. */
  envelope(message: Message): string;
  /** omp's context as of the inbox's last event: isIdle, abort, compact, ui. */
  context(): InboxContext;
  /**
   * Whether the inbox would let a message in now, by its own rule: idle, the input empty or left, no message sent whose
   * turn has not started, the person not just stopped a turn.
   */
  free(): boolean;
  /** Wakes the agent with a message the plugin made, in this session's envelope; the next delivery waits for its turn. */
  send(message: Message): void;
  /** Stops the turn in progress for the plugin: not counted as the person stopping it, so messages do not wait for him. */
  abort(): void;
  /** Adds a line to the agent's spool log (`log.jsonl`). */
  log(entry: { event: string; text: string; message?: string }): void;
}

/** What a plugin's extension hook may give back. */
export interface PluginHooks {
  /**
   * Offered each message carrying data (`msg --data`) as soon as the inbox reads it, ahead of the others, whatever the
   * agent is doing. True: the plugin takes it (recorded as delivered, `how: 'plugin'`), and the inbox does nothing
   * more with it. One no plugin takes goes in under the inbox's rule, as any other.
   */
  take?(message: Message): boolean;
  /** While true, the inbox lets nothing else in: messages wait in the queue. Asked at every look, so keep it cheap. */
  holds?(): boolean;
}

export interface Plugin {
  /** Rules for groups, by name. */
  groups?: Record<string, GroupRules>;
  /** As an omp starts: false keeps it out entirely (no identity, no inbox, never listed), as in a private space. */
  admit?(start: StartInfo): boolean | Promise<boolean>;
  /** For an agent minted now: its role (its handle's prefix, and its role in policies), its first groups, and its name: from a list, or a theme (themes.ts), which has an icon too. */
  mint?(start: StartInfo): (Given & { theme?: string }) | undefined;
  /** What its status line shows after its handle and groups. */
  status?(agent: AgentEntry): string | undefined;
  /** Lines for its system prompt, after the inbox's own. */
  prompt?(agent: AgentEntry): string[] | undefined;
  /** Runs in its omp, with omp's API: anything else the plugin does there. */
  extension?(pi: InboxPi, inbox: PluginInbox): PluginHooks | undefined;
}

export interface Loaded {
  file: string;
  plugin: Plugin;
}

/** A plugin's name, as an envelope's tag shows it (`<omw_team_...>`): its file name without `.ts` or `.js`. */
export function pluginName(file: string): string {
  return basename(file, extname(file));
}

/** What a plugin's name may be, so it reads plainly in an envelope's tag: lower case letters, digits and `-`. */
export const PLUGIN_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Where a folder keeps its plugins, under it. */
export const PLUGIN_DIR = join('.agents', NAME, 'plugins');

const HOOKS = ['admit', 'mint', 'status', 'prompt', 'extension'] as const;
const RULES = ['closed', 'policy', 'unverified', 'context'];

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** What is wrong with a policy, or null. */
export function policyProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object') return 'is not an object';
  const { unverified, routes } = value as { unverified?: unknown; routes?: unknown };
  if (unverified !== 'refuse' && unverified !== 'deliver') return 'has "unverified" other than "refuse" or "deliver"';
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) return 'has no "routes" object of sender role to recipient roles';
  for (const from in routes) if (!isStrings((routes as Record<string, unknown>)[from])) return `has "routes.${from}" that is not a list of roles`;
  return null;
}

/** What is wrong with a module's default export as a plugin, or null. */
export function pluginProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object') return 'its default export is not a plugin object';
  const plugin = value as Record<string, unknown>;
  for (const hook of HOOKS) if (plugin[hook] !== undefined && typeof plugin[hook] !== 'function') return `"${hook}" is not a function`;
  const groups = plugin.groups;
  if (groups === undefined) return null;
  if (!groups || typeof groups !== 'object') return '"groups" is not an object of group rules';
  for (const [name, rules] of Object.entries(groups)) {
    if (!rules || typeof rules !== 'object') return `the rules of "${name}" are not an object`;
    for (const key in rules) if (!RULES.includes(key)) return `the rules of "${name}" have "${key}" (the rules are ${RULES.join(', ')})`;
    const { closed, policy, unverified, context } = rules as GroupRules;
    if (closed !== undefined && typeof closed !== 'boolean') return `"${name}.closed" is not true or false`;
    if (unverified !== undefined && unverified !== 'deliver' && unverified !== 'refuse') return `"${name}.unverified" is not "deliver" or "refuse"`;
    if (context !== undefined && typeof context !== 'string') return `"${name}.context" is not text`;
    const problem = policy === undefined ? null : policyProblem(policy);
    if (problem) return `"${name}.policy" ${problem}`;
  }
  return null;
}

/** The plugins in one folder's plugin folder, by folder: read once per process. */
const inFolder = new Map<string, Loaded[]>();

/**
 * The plugin files `folder` itself keeps, in name order. One may be a link: it is named as the link, and loaded from its
 * real path, since Pi's loader looks for a module's imports beside the link.
 */
function pluginFiles(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(folder, PLUGIN_DIR));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  names.sort();
  const files: string[] = [];
  for (const name of names) if (name.endsWith('.ts') || name.endsWith('.js')) files.push(join(folder, PLUGIN_DIR, name));
  return files;
}

/** A module's default export as a plugin; one that is no plugin throws. */
function asPlugin(file: string, module: { default?: unknown }): Loaded {
  const name = pluginName(file);
  if (!PLUGIN_NAME.test(name)) throw new Error(`Plugin ${file}: invalid name "${name}", use lower case letters, digits and -.`);
  const problem = pluginProblem(module.default);
  if (problem) throw new Error(`Plugin ${file}: ${problem}.`);
  return { file, plugin: module.default as Plugin };
}

/**
 * The plugins `folder` itself keeps, in name order. A plugin that does not load, or is no plugin, throws. Loaded with
 * Bun's synchronous require, which refuses a module that another `import` is loading at that moment (omp's extensions,
 * as omp starts): the extension loads its plugins with loadPluginsFor first, and this then finds them cached.
 */
function pluginsIn(folder: string): Loaded[] {
  let loaded = inFolder.get(folder);
  if (loaded) return loaded;
  loaded = [];
  // Loaded at run time on purpose: plugins are whatever the folders hold.
  for (const file of pluginFiles(folder)) {
    let module: { default?: unknown };
    try {
      module = require(realpathSync(file));
    } catch (error) {
      failedToLoad(file, error as Error);
    }
    loaded.push(asPlugin(file, module));
  }
  inFolder.set(folder, loaded);
  return loaded;
}

/**
 * The folders whose plugins apply to an agent spawned in `folder`: it, then each folder above it, then the machine's
 * (the home folder), which applies to every agent wherever it runs (/tmp, another disk).
 */
function chain(folder: string, machine: string): string[] {
  const folders: string[] = [];
  for (let at = resolve(folder); ; ) {
    folders.push(at);
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  const home = resolve(machine);
  if (!folders.includes(home)) folders.push(home);
  return folders;
}

/**
 * The plugins that apply to an agent spawned in `folder`: its own folder's first, then each folder above it, then the
 * machine's. `machine` is the home folder, but in tests.
 */
export function pluginsFor(folder: string, machine = homeDir()): Loaded[] {
  const found: Loaded[] = [];
  for (const at of chain(folder, machine)) for (const loaded of pluginsIn(at)) found.push(loaded);
  return found;
}

/** An error of a plugin's own code as it loads, with the file it came from: its message alone does not say. */
function failedToLoad(file: string, error: Error): never {
  throw new Error(`the plugin ${file} does not load: ${error.message}`, { cause: error });
}

/** Whether the plugins that apply to `folder` are loaded, so pluginsFor finds them without a require. */
export function pluginsLoaded(folder: string, machine = homeDir()): boolean {
  for (const at of chain(folder, machine)) if (!inFolder.has(at)) return false;
  return true;
}

/** pluginsFor, each plugin loaded with `await import()`: what the extension uses as omp starts. */
export async function loadPluginsFor(folder: string, machine = homeDir()): Promise<Loaded[]> {
  for (const at of chain(folder, machine)) {
    if (inFolder.has(at)) continue;
    const loaded: Loaded[] = [];
    // Loaded at run time on purpose: plugins are whatever the folders hold.
    for (const file of pluginFiles(at)) loaded.push(asPlugin(file, await import(realpathSync(file)).catch((error) => failedToLoad(file, error))));
    inFolder.set(at, loaded);
  }
  return pluginsFor(folder, machine);
}
