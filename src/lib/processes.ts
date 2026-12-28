import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { PROGRAMS } from './harness.ts';

/** A running process, as far as this tool needs it. */
export interface ProcessInfo {
  parent: number;
  /** Its controlling terminal; empty when it has none. */
  terminal: string;
  /** Its program's name (`omp`, `herdr`). */
  name: string;
}

/** Looks a process up; null when it is gone. */
export type ProcessLookup = (pid: number) => ProcessInfo | null;

/**
 * A process's /proc stat on Linux: its name, and the fields after it (`state ppid pgrp session tty_nr ...`, from
 * field 3 on). Null when it is gone.
 */
function procStat(pid: number): { name: string; fields: string[] } | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return null;
  }
  // `pid (name) state ...`: the name may hold spaces and parentheses.
  const close = stat.lastIndexOf(')');
  return { name: stat.slice(stat.indexOf('(') + 1, close), fields: stat.slice(close + 2).split(' ') };
}

/**
 * When a process started, in clock ticks since boot (Linux), so a pid the system gave again to another process is not
 * taken for the first; null where the system does not say cheaply, or when it is gone.
 */
export function processStart(pid: number): string | null {
  if (process.platform !== 'linux') return null;
  // Field 22, starttime.
  return procStat(pid)?.fields[19] ?? null;
}

/** Every process, one line each: `pid ppid name`. */
const WINDOWS_QUERY = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }';

/** The output of WINDOWS_QUERY, by pid; `.exe` dropped from names. Windows has no controlling terminals. */
export function parseWindowsProcesses(text: string): Map<number, ProcessInfo> {
  const processes = new Map<number, ProcessInfo>();
  for (const line of text.split('\n')) {
    const match = /^(\d+) (\d+) (.+?)(?:\.exe)?\r?$/i.exec(line);
    if (match) processes.set(Number(match[1]), { parent: Number(match[2]), terminal: '', name: match[3]! });
  }
  return processes;
}

/** How long one Windows process list serves lookups: a walk up the parents then costs one PowerShell query. */
const WINDOWS_LIST_MS = 1000;
let windowsList: { at: number; processes: Map<number, ProcessInfo> } | null = null;

function windowsProcess(pid: number): ProcessInfo | null {
  const now = Date.now();
  if (!windowsList || now - windowsList.at > WINDOWS_LIST_MS) {
    const args = ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY];
    const out = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true }).stdout ?? '';
    windowsList = { at: now, processes: parseWindowsProcesses(out) };
  }
  return windowsList.processes.get(pid) ?? null;
}

/** A process from /proc on Linux, PowerShell on Windows, else `ps` (macOS); null when it is gone. */
export const processOf: ProcessLookup = (pid) => {
  if (process.platform === 'win32') return windowsProcess(pid);
  if (process.platform === 'linux') {
    const stat = procStat(pid);
    if (!stat) return null;
    const { fields } = stat;
    return { parent: Number(fields[1]), terminal: fields[4] === '0' ? '' : fields[4]!, name: stat.name };
  }
  const out = spawnSync('ps', ['-o', 'ppid=,tty=,comm=', '-p', String(pid)], { encoding: 'utf8' }).stdout?.trim();
  if (!out) return null;
  const [parent, terminal, ...name] = out.split(/\s+/);
  return { parent: Number(parent), terminal: terminal === '??' || terminal === '-' ? '' : terminal!, name: basename(name.join(' ')) };
};

/** How far up a process's ancestors are walked: deeper than any real chain, so a loop never runs forever. */
const MAX_DEPTH = 64;

/** The nearest process above `pid` running `program`; null when there is none. */
export function nearestAncestor(program: string, pid = process.pid, lookup = processOf): number | null {
  for (let at = lookup(pid)?.parent ?? 0, depth = 0; at > 0 && depth < MAX_DEPTH; depth++) {
    const info = lookup(at);
    if (!info || info.parent === at) return null;
    if (info.name === program) return at;
    at = info.parent;
  }
  return null;
}

/** The processes `pid` started that still run. */
function childrenOf(pid: number): number[] {
  if (process.platform === 'win32') {
    windowsProcess(pid);
    return [...windowsList!.processes].filter(([, info]) => info.parent === pid).map(([child]) => child);
  }
  let out: string;
  if (process.platform === 'linux') {
    try {
      out = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8');
    } catch {
      return [];
    }
  } else {
    out = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout ?? '';
  }
  return out.split(/\s+/).filter(Boolean).map(Number);
}

/** The process that is `program` itself, at or below `pid`: npm and Volta start it through others of the same name. */
export function innermost(program: string, pid: number): number {
  for (let at = pid; ; ) {
    const below = childrenOf(at).find((child) => processOf(child)?.name === program);
    if (below === undefined) return at;
    at = below;
  }
}

/** A process's command line, its arguments separated by spaces; '' when it is gone. */
export function commandLine(pid: number): string {
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
    } catch {
      return '';
    }
  }
  const [program, args] =
    process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]]
      : ['ps', ['-o', 'args=', '-p', String(pid)]];
  return spawnSync(program as string, args as string[], { encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';
}

/**
 * Whether `pid` runs within `ancestor`: it is `ancestor`, or `ancestor` is the nearest process above it running the
 * same program or a harness (harness.ts). A command an agent's omp runs is within it, with a terminal of its own or not
 * (a bash tool run in a pty); one that an omp or a Pi opened from that shell runs is within that other one instead.
 */
export function runsWithin(ancestor: number, pid = process.pid, lookup = processOf): boolean {
  if (pid === ancestor) return true;
  const top = lookup(ancestor);
  if (!top) return false;
  for (let at = lookup(pid)?.parent ?? 0, depth = 0; at > 0 && depth < MAX_DEPTH; depth++) {
    if (at === ancestor) return true;
    const info = lookup(at);
    if (!info || info.parent === at || info.name === top.name || PROGRAMS.has(info.name.replace(/\.exe$/i, ''))) return false;
    at = info.parent;
  }
  return false;
}

/**
 * Whether `pid` runs as a herdr pane's own process: below a herdr process, with the pane's terminal, as has every
 * process between the two that has a terminal. An omp opened from inside a pane in another terminal window
 * (`konsole -e omp`) inherits the pane's variables, but not its terminal; one started outside herdr has no herdr above.
 * Windows has no controlling terminals: there, being below herdr is the whole check.
 */
export function inHerdrPane(pid = process.pid, lookup = processOf, platform: NodeJS.Platform = process.platform): boolean {
  let terminal = '';
  for (let at = pid, depth = 0; at > 0 && depth < MAX_DEPTH; depth++) {
    const info = lookup(at);
    if (!info) return false;
    if (info.name === 'herdr') return terminal !== '' || platform === 'win32';
    if (info.terminal) {
      if (terminal && info.terminal !== terminal) return false;
      terminal = info.terminal;
    }
    if (info.parent === at) return false;
    at = info.parent;
  }
  return false;
}
