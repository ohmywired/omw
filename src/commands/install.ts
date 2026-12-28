import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { parseOptions, type Command } from '../lib/command.ts';
import { NAME } from '../lib/name.ts';
import { writeJsonAtomic } from '../lib/spool.ts';
import {
  binDir,
  CLAUDE_MOD,
  claudeDir,
  codexDir,
  ENTRY,
  EXTENSION,
  ompAgentDir,
  OPENCODE_SERVER,
  OPENCODE_TUI,
  opencodeDir,
  PI_EXTENSION,
  piAgentDir,
  SKILLS,
  stateDir,
  tilde,
} from '../lib/paths.ts';
import { removeTheme, themeFile } from './theme.ts';

const USAGE = '[--codex] [--claude [--check]] [--opencode [--check]] [--no-extension] [--force]';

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

/** What goes in OpenCode's plugins folder: its server part and its TUI part, each loading from this checkout. */
export function opencodeFiles(folder: string, server = OPENCODE_SERVER, tui = OPENCODE_TUI): [string, string][] {
  return [
    [
      join(folder, 'index.ts'),
      `// The ${NAME} server plugin for opencode (${MARK}): the plugin lives in its checkout.\nexport { default } from ${JSON.stringify(server)};\n`,
    ],
    [
      join(folder, 'tui.ts'),
      `// The ${NAME} TUI plugin for opencode (${MARK}): the plugin lives in its checkout.\n` +
        `import { StyledText, TextRenderable } from '@opentui/core';\n` +
        `import { createSignal } from 'solid-js';\n` +
        `import { createOpencodeTui } from ${JSON.stringify(tui)};\n` +
        `export default createOpencodeTui({ StyledText, TextRenderable, createSignal });\n`,
    ],
  ];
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

/** Our commands an agent may run without being asked. */
const AGENT_COMMANDS = ['msg', 'agents', 'groups', 'rename', 'role', 'join', 'leave', 'inbox', 'draft'];

interface HookCommand {
  type: string;
  command?: string;
  timeout?: number;
}

/** The part of Codex's hooks.json this changes. */
interface HooksFile {
  hooks?: Record<string, { hooks: HookCommand[] }[]>;
}

/** The part of Claude Code's settings.json this changes. */
interface SettingsFile {
  permissions?: { allow?: string[] };
}

/** Whether a hook's command is ours. */
function isOurs(command: string | undefined): boolean {
  return command !== undefined && new RegExp(`\\b${NAME}(\\.cmd)?["']? hook codex$`).test(command);
}

/**
 * Changes a JSON file that is the person's own, only as `change` does; what it leaves the same is not written. `on` says
 * whether ours goes in or comes out. Returns the line saying what was done, null when there was nothing to take out.
 */
function editJson<T extends object>(path: string, on: boolean, what: string, change: (before: T) => T): string | null {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (text === null && !on) return null;
  const before = JSON.parse(text ?? '{}') as T;
  const after = change(before);
  if (JSON.stringify(after) === JSON.stringify(before)) return on ? `unchanged  ${tilde(path)}` : null;
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(text === null ? path : realpathSync(path), after);
  return on ? `wrote      ${tilde(path)}` : `removed    ${NAME}'s ${what} from ${tilde(path)}`;
}

/** Puts our hooks (`command`) in Codex's hooks.json, or takes them out (null). */
export function placeHooks(path: string, command: string | null): string | null {
  return editJson<HooksFile>(path, command !== null, 'hooks', (before) => {
    const hooks: NonNullable<HooksFile['hooks']> = {};
    for (const [event, groups] of Object.entries(before.hooks ?? {})) {
      const kept = groups.filter((group) => !group.hooks.some((hook) => isOurs(hook.command)));
      if (kept.length || !groups.length) hooks[event] = kept;
    }
    if (command !== null) {
      for (const [event, timeout] of Object.entries(HOOK_EVENTS)) (hooks[event] ??= []).push({ hooks: [{ type: 'command', command, timeout }] });
    }
    // What we leave empty we take away: it was ours.
    const { hooks: _, ...rest } = before;
    return Object.keys(hooks).length ? { ...before, hooks } : rest;
  });
}

/** Lets a Claude Code agent run our commands without asking, in its settings.json, or takes that out. */
export function placePermissions(path: string, on: boolean): string | null {
  return editJson<SettingsFile>(path, on, 'permissions', (before) => {
    const rules = AGENT_COMMANDS.map((name) => `Bash(${NAME} ${name}:*)`);
    const allow = (before.permissions?.allow ?? []).filter((rule) => !rules.includes(rule));
    if (on) allow.push(...rules);
    const { allow: _, ...others } = before.permissions ?? {};
    const permissions = allow.length ? { ...others, allow } : others;
    const { permissions: __, ...rest } = before;
    return Object.keys(permissions).length ? { ...before, permissions } : rest;
  });
}

/** The first Claude Code whose mods can hold a process open (`$.process.open`). */
const CLAUDE_SINCE = [2, 1, 336];
/** The first OpenCode with the V2 server, TUI and RPC plugin APIs. */
const OPENCODE_SINCE = [2, 1, 0];

/** Why this Claude Code cannot run the mod, or null. One that does not answer is not judged. */
export function claudeProblem(version: string): string | null {
  const found = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!found) return null;
  for (let index = 0; index < CLAUDE_SINCE.length; index++) {
    const part = Number(found[index + 1]);
    if (part > CLAUDE_SINCE[index]!) return null;
    if (part < CLAUDE_SINCE[index]!) return `Claude Code ${found[0]} is too old for ${NAME}: run \`claude update\` (needs ${CLAUDE_SINCE.join('.')} or later).`;
  }
  return null;
}

/** Why this OpenCode cannot run the V2 plugin, or null. One that does not answer is not judged. */
export function opencodeProblem(version: string): string | null {
  const found = /(?:^|[\s/v])(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!found) return null;
  for (let index = 0; index < OPENCODE_SINCE.length; index++) {
    const part = Number(found[index + 1]);
    if (part > OPENCODE_SINCE[index]!) return null;
    if (part < OPENCODE_SINCE[index]!) {
      return `OpenCode ${found[1]}.${found[2]}.${found[3]} is too old for ${NAME}: upgrade OpenCode (needs 2.1 or later).`;
    }
  }
  return null;
}

/** The mod's files as Claude Code reads them: this checkout's, marked as ours, starting the inbox of this checkout with `bun`. */
export function modFiles(folder: string, bun = process.execPath): [string, string][] {
  const read = (...path: string[]) => readFileSync(join(CLAUDE_MOD, ...path), 'utf8');
  const marked = (text: string) => {
    const manifest = JSON.parse(text) as { description: string };
    return `${JSON.stringify({ ...manifest, description: `${manifest.description}, ${MARK}` }, null, 2)}\n`;
  };
  const command = JSON.stringify([bun, ENTRY, 'bridge', 'claude']);
  return [
    [join(folder, '.claude-plugin', 'plugin.json'), marked(read('.claude-plugin', 'plugin.json'))],
    [join(folder, 'hooks', 'hooks.json'), marked(read('hooks', 'hooks.json'))],
    [join(folder, 'hooks', 'register.js'), `// ${MARK}: edit it in ${CLAUDE_MOD}.\n${read('hooks', 'register.js').replace("['__COMMAND__']", command)}`],
  ];
}

/**
 * Whether the mod in `folder` can start its inbox and is this checkout's: a line for each check, and what repairs it,
 * null when nothing needs it. A Bun installed anew may have left the path the mod starts it by.
 */
export function checkMod(folder: string): { lines: string[]; fix: string | null } {
  const lines: string[] = [];
  let right = true;
  const say = (good: boolean, text: string) => {
    right &&= good;
    lines.push(`${good ? 'ok   ' : 'wrong'}  ${text}`);
  };
  const script = join(folder, 'hooks', 'register.js');
  const found = existsSync(script) ? /^const COMMAND = (\["[^\n]*\])$/m.exec(readFileSync(script, 'utf8'))?.[1] : undefined;
  const bun = found ? (JSON.parse(found) as string[])[0]! : undefined;
  if (bun === undefined) say(false, `command: none in ${tilde(script)}`);
  else say(existsSync(bun), `command: ${bun} ${existsSync(bun) ? 'exists' : 'does not exist'}`);
  const stale: string[] = [];
  for (const [path, text] of modFiles(folder, bun)) if (!existsSync(path) || readFileSync(path, 'utf8') !== text) stale.push(tilde(path));
  say(!stale.length, stale.length ? `mod: missing, or not as in this checkout: ${stale.join(', ')}` : `mod: ${tilde(folder)} is as in this checkout`);
  return { lines, fix: right ? null : `${NAME} install --claude` };
}

/** Whether OpenCode's installed plugin files match this checkout and point to files that exist. */
export function checkOpencode(folder: string): { lines: string[]; fix: string | null } {
  const lines: string[] = [];
  let right = true;
  const say = (good: boolean, text: string) => {
    right &&= good;
    lines.push(`${good ? 'ok   ' : 'wrong'}  ${text}`);
  };
  const sources = [OPENCODE_SERVER, OPENCODE_TUI];
  const missingSources = sources.filter((file) => !existsSync(file)).map(tilde);
  say(!missingSources.length, missingSources.length ? `checkout: missing ${missingSources.join(', ')}` : `checkout: ${tilde(OPENCODE_SERVER)} and ${tilde(OPENCODE_TUI)} exist`);
  const stale: string[] = [];
  for (const [path, text] of opencodeFiles(folder)) if (!existsSync(path) || readFileSync(path, 'utf8') !== text) stale.push(tilde(path));
  say(!stale.length, stale.length ? `plugin: missing, or not as in this checkout: ${stale.join(', ')}` : `plugin: ${tilde(folder)} is as in this checkout`);
  return { lines, fix: right ? null : `${NAME} install --opencode` };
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
  const opencode = opencodeDir();
  const opencodePlugin = join(opencode, 'plugins', NAME);
  return {
    claude: { settings: join(claude, 'settings.json'), mod: join(claude, 'skills', `${NAME}-inbox`), skill: join(claude, 'skills', NAME, 'SKILL.md') },
    codex: {
      hooks: join(codex, 'hooks.json'),
      rules: join(codex, 'rules', `${NAME}.rules`),
      skill: join(codex, 'skills', NAME, 'SKILL.md'),
    },
    opencode: {
      plugin: opencodePlugin,
      server: join(opencodePlugin, 'index.ts'),
      skill: join(opencode, 'skills', NAME, 'SKILL.md'),
      skills: names.map((name) => ({ name, path: join(opencode, 'skills', name, 'SKILL.md') })),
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
 * alike. With `codex`, also Codex's hooks, rules and skill; with `claude`, Claude Code's mod,
 * permissions and skill; with `opencode`, OpenCode's server and TUI plugin parts and skills.
 */
export function install(
  options: { extension: boolean; force: boolean; codex?: boolean; claude?: boolean; opencode?: boolean },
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
  if (options.opencode || existsSync(where.opencode.server)) {
    if (options.opencode) {
      const problem = opencodeProblem(spawnSync('opencode', ['--version'], { encoding: 'utf8', shell: platform === 'win32' }).stdout ?? '');
      if (problem) return { lines, failed: problem };
    }
    if (!options.extension) lines.push(`skipped    ${tilde(where.opencode.plugin)} (--no-extension)`);
    else steps.push(...opencodeFiles(where.opencode.plugin));
    for (const skill of where.opencode.skills) steps.push([skill.path, skillText(join(SKILLS, skill.name, 'SKILL.md'))]);
  }
  if (options.codex) {
    steps.push([where.codex.rules, CODEX_RULES], [where.codex.skill, skillText(join(SKILLS, NAME, 'SKILL.md'))]);
  }
  if (options.claude) {
    const problem = claudeProblem(spawnSync('claude', ['--version'], { encoding: 'utf8', shell: platform === 'win32' }).stdout ?? '');
    if (problem) return { lines, failed: problem };
    steps.push(...modFiles(where.claude.mod), [where.claude.skill, skillText(join(SKILLS, NAME, 'SKILL.md'))]);
  }
  for (const [target, content, mode] of steps) {
    const done = place(target, content, options.force, mode);
    if ('failed' in done) return { lines, failed: done.failed };
    lines.push(done.line);
  }
  if (options.codex) {
    lines.push(placeHooks(where.codex.hooks, `"${where.command}" hook codex`)!);
    lines.push(`Codex: run \`codex features disable daemon_auto_start\`, start it with \`${NAME} codex\`, and trust the hooks when it asks.`);
  }
  if (options.claude) lines.push(placePermissions(where.claude.settings, true)!);
  // The agents' messages and input boxes: readable by their owner only (Windows: the profile folder's own rights).
  const state = stateDir();
  mkdirSync(state, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') chmodSync(state, 0o700);
  const onPath = path.split(delimiter).some((folder) => (platform === 'win32' ? folder.toLowerCase() === bin.toLowerCase() : folder === bin));
  if (!onPath) lines.push(`Warning: ${tilde(bin)} is not in your PATH.`);
  // `bun i` runs this without options: a person with Claude Code, Codex or OpenCode learns here what turns them on.
  const optional = [
    ['claude', 'Claude Code', claudeDir()],
    ['codex', 'Codex', codexDir()],
    ['opencode', 'OpenCode', opencodeDir()],
  ] as const;
  for (const [harness, label, folder] of optional) {
    if (!options[harness] && !existsSync(where[harness].skill) && existsSync(folder)) {
      lines.push(`${label} is here but not set up: ${NAME} install --${harness}`);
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
  const skills = [
    ...where.harnesses.flatMap((harness) => harness.skills),
    ...where.opencode.skills,
    { name: NAME, path: where.codex.skill },
    { name: NAME, path: where.claude.skill },
  ];
  const mod = modFiles(where.claude.mod).map(([path]) => path);
  const opencodePlugin = opencodeFiles(where.opencode.plugin).map(([path]) => path);
  const files = [
    where.command,
    where.codex.rules,
    ...mod,
    ...opencodePlugin,
    ...where.harnesses.map((harness) => harness.extension),
    ...skills.map((skill) => skill.path),
  ];
  const lines: string[] = [];
  for (const line of [placeHooks(where.codex.hooks, null), placePermissions(where.claude.settings, false)]) if (line) lines.push(line);
  for (const path of files) {
    if (!existsSync(path)) continue;
    if (!readFileSync(path, 'utf8').includes(MARK)) {
      lines.push(`kept       ${tilde(path)} (not created by ${NAME})`);
      continue;
    }
    rmSync(path);
    lines.push(`removed    ${tilde(path)}`);
  }
  for (const folder of [...skills.map((skill) => dirname(skill.path)), ...mod.map((path) => dirname(path)), where.claude.mod, where.opencode.plugin]) {
    try {
      rmdirSync(folder);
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
    if (removeTheme()) console.log(`removed    ${tilde(themeFile())}`);
    return 0;
  },
};

export const installCommand: Command = {
  name: 'install',
  summary: 'Installs the command, the omp and Pi extensions and the skills (bun i runs it); --codex, --claude and --opencode set those up',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, [], ['no-extension', 'force', 'codex', 'claude', 'opencode', 'check']);
    if (typeof parsed === 'string' || parsed.rest.length) {
      console.error(`${typeof parsed === 'string' ? `${parsed}. ` : ''}Usage: ${NAME} install ${USAGE}`);
      return 1;
    }
    if (parsed.flags.has('check')) {
      const checkClaude = parsed.flags.has('claude');
      const checkOpencodeFlag = parsed.flags.has('opencode');
      if (checkClaude === checkOpencodeFlag || parsed.flags.size > 2) {
        console.error(`--check goes with --claude or --opencode alone: ${NAME} install --claude --check`);
        return 1;
      }
      const { lines, fix } = checkClaude
        ? checkMod(targets(process.platform).claude.mod)
        : checkOpencode(targets(process.platform).opencode.plugin);
      for (const line of lines) console.log(line);
      if (fix) console.log(`fix: ${fix}`);
      return fix ? 1 : 0;
    }
    const { lines, failed } = install({
      extension: !parsed.flags.has('no-extension'),
      force: parsed.flags.has('force'),
      codex: parsed.flags.has('codex'),
      claude: parsed.flags.has('claude'),
      opencode: parsed.flags.has('opencode'),
    });
    for (const line of lines) console.log(line);
    if (failed) {
      console.error(`Stopped: ${failed}`);
      return 1;
    }
    return 0;
  },
};
