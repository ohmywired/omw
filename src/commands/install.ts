import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { parseOptions, type Command } from '../lib/command.ts';
import type { HookHarness } from '../lib/hooks.ts';
import { NAME } from '../lib/name.ts';
import { writeJsonAtomic } from '../lib/spool.ts';
import { binDir, claudeDir, codexDir, ENTRY, EXTENSION, ompAgentDir, PI_EXTENSION, piAgentDir, SKILLS, stateDir, tilde } from '../lib/paths.ts';

const USAGE = '[--codex] [--claude] [--no-extension] [--force]';

/** The words that mark a file as ours, so a later install replaces it and nothing else. */
const MARK = `written by ${NAME} install`;

/**
 * The launcher on the PATH, running this checkout's command: a Bun script, or on Windows a `.cmd` (what cmd and
 * PowerShell run by name).
 */
export function launcher(platform: NodeJS.Platform = process.platform, entry = ENTRY): { file: string; text: string } {
  if (platform === 'win32') return { file: `${NAME}.cmd`, text: `@echo off\r\nrem The ${NAME} command (${MARK}).\r\nbun "${entry}" %*\r\n` };
  return {
    file: NAME,
    text: `#!/usr/bin/env bun\n// The ${NAME} command (${MARK}): bun i in its checkout writes it again.\nconst { main } = await import(${JSON.stringify(entry)});\nprocess.exitCode = await main(process.argv.slice(2));\n`,
  };
}

/**
 * What goes in a harness's extensions folder: a file that loads the extension from this checkout. A file rather than a
 * symlink, which Windows lets only administrators and developer mode make.
 */
export function extensionStub(harness = 'omp', extension = EXTENSION): string {
  return `// The ${NAME} inbox for ${harness} (${MARK}): the extension lives in its checkout.\nexport { default } from ${JSON.stringify(extension)};\n`;
}

/** The skills this checkout ships: each folder of `docs/skills/` holding a SKILL.md, named as the folder. */
export function skillNames(skills = SKILLS): string[] {
  const names: string[] = [];
  for (const entry of readdirSync(skills, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(skills, entry.name, 'SKILL.md'))) names.push(entry.name);
  }
  return names.sort();
}

/** A skill as a harness reads it: this checkout's, with the line saying where to edit it. */
export function skillText(skill: string): string {
  // A checkout with Windows line ends included.
  const text = readFileSync(skill, 'utf8').replace(/\r\n/g, '\n');
  const end = text.indexOf('\n---\n', 4);
  if (!text.startsWith('---\n') || end === -1) throw new Error(`${skill} has no front matter.`);
  return `${text.slice(0, end + 5)}<!-- ${MARK} from ${skill}: edit it there. -->\n${text.slice(end + 5)}`;
}

/** The events our hook runs at, each with its timeout in seconds. */
const HOOK_EVENTS = { SessionStart: 10, UserPromptSubmit: 10, PostToolUse: 10, Stop: 10, Interrupt: 3, SessionEnd: 3 };
/** The hook that waits in an idle Claude Code may wait 23 days: a longer one overflows a timer of milliseconds. */
const WAIT_SECONDS = 2_000_000;

/** Our commands an agent may run without being asked. */
const AGENT_COMMANDS = ['msg', 'agents', 'groups', 'join', 'leave', 'inbox', 'draft'];

interface HookCommand {
  type: string;
  command?: string;
  timeout?: number;
  asyncRewake?: boolean;
}

/** The part of Codex's hooks.json and Claude Code's settings.json this changes. */
interface HooksFile {
  hooks?: Record<string, { hooks: HookCommand[] }[]>;
  permissions?: { allow?: string[] };
}

/** Whether a hook's command is ours. */
function isOurs(command: string | undefined): boolean {
  return command !== undefined && new RegExp(`\\b${NAME}(\\.cmd)?["']? hook (codex|claude)( wait)?$`).test(command);
}

/**
 * Puts our hooks (`command`) in Codex's hooks.json or Claude Code's settings.json, or takes them out (null); everything
 * else stays. The file is the person's own, so it is changed only as asked. For Claude Code, also the hook that waits,
 * and the permission to run our commands. Returns the line saying what was done, null when there was nothing to do.
 */
export function placeHooks(path: string, harness: HookHarness, command: string | null): string | null {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (text === null && command === null) return null;
  const before = JSON.parse(text ?? '{}') as HooksFile;
  const hooks: NonNullable<HooksFile['hooks']> = {};
  for (const [event, groups] of Object.entries(before.hooks ?? {})) {
    const kept = groups.filter((group) => !group.hooks.some((hook) => isOurs(hook.command)));
    if (kept.length || !groups.length) hooks[event] = kept;
  }
  if (command !== null) {
    for (const [event, timeout] of Object.entries(HOOK_EVENTS)) {
      const ours: HookCommand[] = [{ type: 'command', command, timeout }];
      if (harness === 'claude' && (event === 'SessionStart' || event === 'Stop')) {
        ours.push({ type: 'command', command: `${command} wait`, timeout: WAIT_SECONDS, asyncRewake: true });
      }
      (hooks[event] ??= []).push({ hooks: ours });
    }
  }
  const after: HooksFile = { ...before };
  // What we leave empty we take away: it was ours.
  if (Object.keys(hooks).length) after.hooks = hooks;
  else delete after.hooks;
  if (harness === 'claude') {
    const rules = AGENT_COMMANDS.map((name) => `Bash(${NAME} ${name}:*)`);
    const allow = (before.permissions?.allow ?? []).filter((rule) => !rules.includes(rule));
    if (command !== null) allow.push(...rules);
    const { allow: _, ...permissions } = before.permissions ?? {};
    if (allow.length) after.permissions = { ...permissions, allow };
    else if (Object.keys(permissions).length) after.permissions = permissions;
    else delete after.permissions;
  }
  if (JSON.stringify(after) === JSON.stringify(before)) return command === null ? null : `unchanged  ${tilde(path)}`;
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(text === null ? path : realpathSync(path), after);
  return command === null ? `removed    ${NAME}'s hooks from ${tilde(path)}` : `wrote      ${tilde(path)}`;
}

/** Codex runs commands in a sandbox that hides other processes and the state folder: ours run outside it. */
const CODEX_RULES = `# ${MARK} --codex: ${NAME} needs its state folder and the process list, which Codex's sandbox hides.\nprefix_rule(pattern=["${NAME}", ${JSON.stringify(AGENT_COMMANDS)}], decision="allow")\n`;

/** What install did, a line each, or why it stopped. */
export interface Installed {
  lines: string[];
  failed: string | null;
}

/**
 * Writes `text` to `path` unless it holds it already; refuses to replace a file that is not ours unless forced.
 * Returns the line saying what it did, or why it did not.
 */
function place(path: string, text: string, force: boolean, mode?: number): { line: string } | { failed: string } {
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (existing === text) return { line: `unchanged  ${tilde(path)}` };
  if (existing !== null && !existing.includes(MARK) && !force) {
    return { failed: `${tilde(path)} exists and was not created by ${NAME}. Move it, or rerun with --force to overwrite it.` };
  }
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  writeFileSync(path, text, { mode });
  return { line: `wrote      ${tilde(path)}` };
}

/** Where install puts the command, and each harness's extension and skills. */
function targets(platform: NodeJS.Platform) {
  const names = skillNames();
  const place = (harness: string, folder: string, source: string) => ({
    harness,
    folder,
    source,
    extension: join(folder, 'extensions', `${NAME}.ts`),
    skills: names.map((name) => ({ name, path: join(folder, 'skills', name, 'SKILL.md') })),
  });
  const codex = codexDir();
  const claude = claudeDir();
  return {
    claude: { hooks: join(claude, 'settings.json'), skill: join(claude, 'skills', NAME, 'SKILL.md') },
    codex: {
      hooks: join(codex, 'hooks.json'),
      rules: join(codex, 'rules', `${NAME}.rules`),
      skill: join(codex, 'skills', NAME, 'SKILL.md'),
    },
    command: join(binDir(platform), launcher(platform).file),
    harnesses: [place('omp', ompAgentDir(), EXTENSION), place('pi', piAgentDir(), PI_EXTENSION)],
  };
}

/**
 * Makes the command, the extensions and the skills available, as `bun i` in this checkout does: the launcher on the
 * PATH, then in the folders of omp and Pi, where they exist, a file loading the extension (every omp or Pi loads it)
 * and the skills. Run again, it changes only what is not already so; it never replaces a file that is not its own,
 * unless forced. Which omps it serves beside another inbox extension is a plugin's `admit`. Linux, macOS and Windows
 * alike. With `codex`, also Codex's hooks, rules and skill; with `claude`, Claude Code's hooks,
 * permissions and skill.
 */
export function install(
  options: { extension: boolean; force: boolean; codex?: boolean; claude?: boolean },
  platform: NodeJS.Platform = process.platform,
  path = process.env.PATH ?? process.env.Path ?? '',
): Installed {
  const lines: string[] = [];
  const bin = binDir(platform);
  const where = targets(platform);
  const steps: [string, string, number?][] = [[where.command, launcher(platform).text, 0o755]];
  for (const { harness, folder, source, extension, skills } of where.harnesses) {
    if (!existsSync(folder)) {
      lines.push(`skipped    ${harness}: no ${tilde(folder)} (start ${harness} once, then rerun ${NAME} install)`);
      continue;
    }
    if (!options.extension) lines.push(`skipped    ${tilde(extension)} (--no-extension)`);
    else steps.push([extension, extensionStub(harness, source)]);
    for (const skill of skills) steps.push([skill.path, skillText(join(SKILLS, skill.name, 'SKILL.md'))]);
  }
  if (options.codex) {
    steps.push([where.codex.rules, CODEX_RULES], [where.codex.skill, skillText(join(SKILLS, NAME, 'SKILL.md'))]);
  }
  if (options.claude) steps.push([where.claude.skill, skillText(join(SKILLS, NAME, 'SKILL.md'))]);
  for (const [target, content, mode] of steps) {
    const done = place(target, content, options.force, mode);
    if ('failed' in done) return { lines, failed: done.failed };
    lines.push(done.line);
  }
  if (options.codex) {
    lines.push(placeHooks(where.codex.hooks, 'codex', `"${where.command}" hook codex`)!);
    lines.push('Codex: run `codex features disable daemon_auto_start`, start codex, and trust the hooks when it asks.');
  }
  if (options.claude) lines.push(placeHooks(where.claude.hooks, 'claude', `"${where.command}" hook claude`)!);
  // The agents' messages and input boxes: readable by their owner only (Windows: the profile folder's own rights).
  const state = stateDir();
  mkdirSync(state, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') chmodSync(state, 0o700);
  const onPath = path.split(delimiter).some((folder) => (platform === 'win32' ? folder.toLowerCase() === bin.toLowerCase() : folder === bin));
  if (!onPath) lines.push(`Warning: ${tilde(bin)} is not in your PATH.`);
  // `bun i` runs this without options: a person with Claude Code or Codex learns here what turns them on.
  for (const harness of ['claude', 'codex'] as const) {
    if (!options[harness] && !existsSync(where[harness].skill) && existsSync(dirname(where[harness].hooks))) {
      lines.push(`${harness === 'claude' ? 'Claude Code' : 'Codex'} is here but not set up: ${NAME} install --${harness}`);
    }
  }
  return { lines, failed: null };
}

/**
 * Removes what install put in place: each file that is its own, and a skill's folder left empty. A file that is not its
 * own stays. The state (`agents.json`, the inboxes) stays too: it is the agents' identities and their messages.
 */
export function uninstall(platform: NodeJS.Platform = process.platform): string[] {
  const where = targets(platform);
  const skills = [...where.harnesses.flatMap((harness) => harness.skills), { name: NAME, path: where.codex.skill }, { name: NAME, path: where.claude.skill }];
  const files = [where.command, where.codex.rules, ...where.harnesses.map((harness) => harness.extension), ...skills.map((skill) => skill.path)];
  const lines: string[] = [];
  for (const harness of ['codex', 'claude'] as const) {
    const unhooked = placeHooks(where[harness].hooks, harness, null);
    if (unhooked) lines.push(unhooked);
  }
  for (const path of files) {
    if (!existsSync(path)) continue;
    if (!readFileSync(path, 'utf8').includes(MARK)) {
      lines.push(`kept       ${tilde(path)} (not created by ${NAME})`);
      continue;
    }
    rmSync(path);
    lines.push(`removed    ${tilde(path)}`);
  }
  for (const skill of skills) {
    try {
      rmdirSync(dirname(skill.path));
    } catch {
      // Not empty, or gone: left as it is.
    }
  }
  if (!lines.length) lines.push('Nothing to remove.');
  return lines;
}

export const uninstallCommand: Command = {
  name: 'uninstall',
  summary: 'Removes the command, extension and skills; keeps identities and messages (running agents keep the extension until restarted)',
  usage: '',
  async run(args) {
    if (args.length) {
      console.error(`Usage: ${NAME} uninstall`);
      return 1;
    }
    for (const line of uninstall()) console.log(line);
    return 0;
  },
};

export const installCommand: Command = {
  name: 'install',
  summary: 'Installs the command, the omp and Pi extensions and the skills (bun i runs it); --codex and --claude add hooks for those',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, [], ['no-extension', 'force', 'codex', 'claude']);
    if (typeof parsed === 'string' || parsed.rest.length) {
      console.error(`${typeof parsed === 'string' ? `${parsed}. ` : ''}Usage: ${NAME} install ${USAGE}`);
      return 1;
    }
    const { lines, failed } = install({ extension: !parsed.flags.has('no-extension'), force: parsed.flags.has('force'), codex: parsed.flags.has('codex'), claude: parsed.flags.has('claude') });
    for (const line of lines) console.log(line);
    if (failed) {
      console.error(`Stopped: ${failed}`);
      return 1;
    }
    return 0;
  },
};
