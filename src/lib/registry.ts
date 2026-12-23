import { randomInt } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { shortId } from './ids.ts';
import { NAME } from './name.ts';
import { stateDir } from './paths.ts';
import { alive, writeJsonAtomic } from './spool.ts';

/**
 * Who is who. Every agent has an ID, opaque and lasting, which its records (its inbox among them) hang on; and a
 * handle, a prefix and a name in PascalCase (`AgentGeorge`; `WorkerGeorge` for an agent given the role
 * `worker`), which people and agents use. Handles come from one curated list of names (default_names.txt, beside this file)
 * plus each prefix's easter eggs, are never given twice, even after their agent is gone or renamed, compared without case, and
 * once a prefix has used every name the next round adds a number (`AgentGeorge2`). A plugin can give names of its own,
 * used without a prefix (`Frodo`, then `Frodo2`).
 *
 * The registry, `<state>/agents.json`, keeps every agent ever minted; entries are never deleted. Minting reserves the
 * handle under a lock on it, so two runs at once never give out the same one.
 */

/** Each prefix's easter eggs, in the same pool as the names: they turn up as often as any. */
export const EASTER_EGGS: Record<string, readonly string[]> = {
  Agent: ['Smith', 'Cooper', 'Scully', 'Mulder', 'Carter', 'Coulson', 'Bond', 'Hunt', 'Starling'],
  Captain: [
    'Hook', 'America', 'Planet', 'Nemo', 'Kirk', 'Picard', 'Janeway', 'Ahab', 'Haddock', 'Sparrow', 'Crunch', 'Marvel',
    'Obvious', 'Phillips', 'Flint', 'Morgan', 'Cook', 'Underpants', 'Harlock',
  ],
  Worker: ['Bee', 'Ant', 'Drone', 'Beaver', 'Snake', 'Termite', 'Mole'],
};

export const NAMES_FILE = join(import.meta.dirname, 'default_names.txt');

let names: string[] | null = null;

/** The curated names, as default_names.txt lists them. */
export function curatedNames(): string[] {
  names ??= readFileSync(NAMES_FILE, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  return names;
}

/** A handle's prefix: its role in PascalCase (`worker`: `Worker`), or `Agent` for an agent with none. */
export function prefixOf(role: string | null): string {
  if (!role) return 'Agent';
  return role
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase())
    .join('');
}

/** A prefix's pool: the names, then its easter eggs not already among them (compared without case). */
export function namePool(prefix: string): string[] {
  const seen = new Set<string>();
  return [...curatedNames(), ...(EASTER_EGGS[prefix] ?? [])].filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** `AgentGeorge` in the first round, `AgentGeorge2` in the second, and so on. */
export function handleOf(prefix: string, name: string, round: number): string {
  return `${prefix}${name}${round > 1 ? round : ''}`;
}

/**
 * Hands out a prefix's handles, never one in `taken` (compared without case) nor one it gave already: a random unused
 * name of the lowest round that has one left.
 */
export class HandlePool {
  private readonly taken: Set<string>;
  private round = 0;
  private free: string[] = [];

  constructor(
    readonly prefix: string,
    taken: Iterable<string>,
    private readonly names: readonly string[] = namePool(prefix),
  ) {
    if (!names.length) throw new Error(`No names for the prefix ${prefix}`);
    this.taken = new Set([...taken].map((handle) => handle.toLowerCase()));
  }

  next(): string {
    while (!this.free.length) {
      this.round++;
      this.free = this.names.filter((name) => !this.taken.has(handleOf(this.prefix, name, this.round).toLowerCase()));
    }
    const i = randomInt(this.free.length);
    const name = this.free[i]!;
    this.free[i] = this.free.at(-1)!;
    this.free.pop();
    const handle = handleOf(this.prefix, name, this.round);
    this.taken.add(handle.toLowerCase());
    return handle;
  }
}

/** How many characters of an agent's ID follow `omw_`: 30 bits, drawn again on the rare one already taken. */
const AGENT_ID_LENGTH = 6;

export interface AgentEntry {
  /**
   * What the records hang on: `omw_` and 6 characters of lower-case Crockford base32, unique in the registry. IDs minted
   * before (`agt_` and an xid) stay valid as they are: an ID is opaque, compared whole.
   */
  id: string;
  /** `AgentGeorge`: what people and agents call it. */
  handle: string;
  /** The names it had before: they still reach it, and no other agent gets them. */
  formerly?: string[];
  /** Its role for a group's policy (`captain`, `worker`), given when it was minted; null for a plain agent. */
  role: string | null;
  /** The groups it joined, in the order it joined them; none: the default group. */
  groups: string[];
  /** Shown before its name on its status line. */
  icon?: string;
  /** The folder it started in last. */
  folder: string;
  /** The coding harness it runs in (harness.ts). */
  harness: string;
  /** When it was minted, ISO. */
  created: string;
  /** The herdr pane it last ran in, and that pane's herdr session (pane ids are only unique within one). */
  pane: string | null;
  session: string | null;
  /** The conversation it carries on: its harness's session file. One agent's: recording it for an agent takes it from any other. */
  conversation?: string;
}

export function registryPath(): string {
  return join(stateDir(), 'agents.json');
}

/**
 * Every agent ever minted, oldest first; none when there is no registry yet. A registry that cannot be read, or is not
 * one, throws: read as empty, the next edit would write it back empty and every identity would be lost.
 */
export function readRegistry(path = registryPath()): AgentEntry[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  let parsed: { agents?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Registry ${path} is not valid JSON (${(error as Error).message}): fix or move it.`);
  }
  if (!Array.isArray(parsed?.agents)) throw new Error(`Registry ${path} has no "agents" array: fix or move it.`);
  return parsed.agents as AgentEntry[];
}

/** A lock left empty this long was made by a process that ended before writing its pid in it. */
const EMPTY_LOCK_MS = 5_000;

/**
 * Takes over a lock whose holder ended, as last read (`seen`). Moved aside first, so of two runs doing it at once only
 * one gets it; a lock that is not the one read (taken by a live run meanwhile) is put back.
 */
function breakLock(lock: string, seen: string): void {
  const stale = `${lock}.stale-${process.pid}`;
  try {
    renameSync(lock, stale);
  } catch {
    // Another run took it over first.
    return;
  }
  try {
    if (readFileSync(stale, 'utf8') !== seen) linkSync(stale, lock);
  } catch {
    // A lock was made since: that one holds.
  }
  rmSync(stale, { force: true });
}

/**
 * Holds the registry's lock (`agents.json.lock`, made only if absent, holding its owner's pid) while `edit` changes the
 * entries, then writes them back. A lock whose process has ended is taken over. The state folder is made readable by
 * its owner only: it holds the agents' messages and their input boxes.
 */
export async function editRegistry<T>(edit: (entries: AgentEntry[]) => T, path = registryPath()): Promise<T> {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  for (let tries = 0; ; tries++) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let seen: string;
    try {
      seen = readFileSync(lock, 'utf8');
    } catch {
      continue;
    }
    const holder = Number(seen);
    // Empty: its owner is writing its pid this moment, or ended doing it.
    const ended = holder ? !alive(holder) : Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > EMPTY_LOCK_MS;
    if (ended) {
      breakLock(lock, seen);
      continue;
    }
    if (tries > 2000) throw new Error(`Registry still locked by pid ${holder || 'unknown'} (${lock}).`);
    await sleep(2 + randomInt(8));
  }
  try {
    const entries = readRegistry(path);
    const result = edit(entries);
    writeJsonAtomic(path, { agents: entries });
    return result;
  } finally {
    rmSync(lock, { force: true });
  }
}

/** What plugins give a new agent. */
export interface Given {
  role?: string;
  /** The groups it is in from the start. */
  groups?: string[];
  /** What its name is picked from, used as they are: without the role's prefix. */
  names?: readonly string[];
  /** Shown before its name on its status line. */
  icon?: string;
}

/** Where an agent's harness starts, as the extension sees it: what claimAgent finds or mints its agent by. */
export interface Start {
  /** The ID the agent was started with (`OMW_AGENT_ID`), by whoever started it with one. */
  id?: string;
  /** For a new agent: its role and first groups (its plugins'), asked only when one is minted. */
  mint?: () => Given;
  folder: string;
  /** The conversation omp opened. */
  conversation?: string;
  pane: string | null;
  session: string | null;
  harness: string;
  /**
   * Called with the agent claimed, still under the registry's lock: where the omp says it runs now (its presence), so
   * that another omp starting at the same moment sees it running.
   */
  claimed?: (entry: AgentEntry) => void;
}

/**
 * The agent an omp (or another harness) starting is, recorded with where it runs now: the one it was started as (an ID
 * given); else the one whose conversation it opened (a resume, herdr's restore after a restart included); else the one
 * that last ran in this pane of this herdr session, in this folder and this harness, if it runs no more (omp started
 * again where it was); else a new one, minted. `running` says whether an agent's process runs now: an agent has one at
 * a time, so one opening a conversation another runs as an agent is refused.
 */
export function claimAgent(start: Start, running: (id: string) => boolean, path = registryPath()): Promise<AgentEntry> {
  return editRegistry((entries) => {
    const given = start.id ? entries.find((entry) => entry.id === start.id) : undefined;
    if (start.id && !given) throw new Error(`No agent ${start.id} in the registry (${path}).`);
    const known = given ?? (start.conversation ? entries.find((candidate) => candidate.conversation === start.conversation) : undefined);
    if (known && running(known.id)) {
      throw new Error(`${known.handle} is already running in another ${known.harness} (pane ${known.pane ?? 'unknown'}); this ${start.harness} has no inbox.`);
    }
    const entry =
      known ??
      entries.findLast(
        (candidate) =>
          start.pane !== null &&
          candidate.pane === start.pane &&
          candidate.session === start.session &&
          candidate.folder === start.folder &&
          candidate.harness === start.harness &&
          !running(candidate.id),
      ) ??
      mint(entries, start);
    Object.assign(entry, { folder: start.folder, pane: start.pane, session: start.session });
    if (start.conversation) takeConversation(entries, entry, start.conversation);
    start.claimed?.(entry);
    return { ...entry };
  }, path);
}

function mint(entries: AgentEntry[], start: Start): AgentEntry {
  const given = start.mint?.() ?? {};
  const role = given.role || null;
  const taken = entries.flatMap(namesOf);
  const handle = (given.names ? new HandlePool('', taken, given.names) : new HandlePool(prefixOf(role), taken)).next();
  const entry: AgentEntry = {
    id: `${NAME}_${shortId(AGENT_ID_LENGTH, (candidate) => entries.some((entry) => entry.id === `${NAME}_${candidate}`))}`,
    handle,
    role,
    groups: given.groups ? [...new Set(given.groups)] : [],
    ...(given.icon ? { icon: given.icon } : {}),
    folder: start.folder,
    harness: start.harness,
    created: new Date().toISOString(),
    pane: start.pane,
    session: start.session,
  };
  entries.push(entry);
  return entry;
}

function takeConversation(entries: AgentEntry[], entry: AgentEntry, conversation: string): void {
  for (const other of entries) if (other !== entry && other.conversation === conversation) delete other.conversation;
  entry.conversation = conversation;
}

/** Records the conversation an agent carries on (omp opened another: /new, /resume). */
export function setConversation(id: string, conversation: string, path = registryPath()): Promise<void> {
  return editRegistry((entries) => {
    const entry = entries.find((candidate) => candidate.id === id);
    if (entry) takeConversation(entries, entry, conversation);
  }, path);
}

/**
 * Adds an agent to a group, or takes it out of one. Returns its groups after, or null when it has no entry. An agent
 * that leaves its last group is in the default group again.
 */
export function editGroups(id: string, group: string, join: boolean, path = registryPath()): Promise<string[] | null> {
  return editRegistry((entries) => {
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) return null;
    const at = entry.groups.indexOf(group);
    if (join && at === -1) entry.groups.push(group);
    if (!join && at !== -1) entry.groups.splice(at, 1);
    return entry.groups;
  }, path);
}

/** Every name that reaches an agent: its handle, and those it had. */
function namesOf(entry: AgentEntry): string[] {
  return entry.formerly ? [entry.handle, ...entry.formerly] : [entry.handle];
}

/** The agent with a name, or that had it, given in lower case. */
function named(entries: AgentEntry[], lower: string): AgentEntry | undefined {
  return entries.find((entry) => entry.handle.toLowerCase() === lower || entry.formerly?.some((name) => name.toLowerCase() === lower));
}

function setHandle(entry: AgentEntry, handle: string): void {
  const lower = handle.toLowerCase();
  const formerly = namesOf(entry).filter((name) => name.toLowerCase() !== lower);
  entry.handle = handle;
  if (formerly.length) entry.formerly = formerly;
  else delete entry.formerly;
}

function entryOf(entries: AgentEntry[], id: string): AgentEntry {
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`No agent ${id} in the registry.`);
  return entry;
}

/** Gives an agent another handle, unless another agent has it or had it: a message to that name is for that agent. */
export function rename(id: string, handle: string, path = registryPath()): Promise<void> {
  return editRegistry((entries) => {
    const entry = entryOf(entries, id);
    const other = named(entries, handle.toLowerCase());
    if (other && other !== entry) {
      throw new Error(`${handle} is taken${other.handle.toLowerCase() === handle.toLowerCase() ? '' : `: ${other.handle} was called that`}.`);
    }
    setHandle(entry, handle);
  }, path);
}

/**
 * Sets an agent's role, or none. A handle that starts with its role follows it (`AgentGeorge`, as a reviewer, is
 * `ReviewerGeorge`), with a number when that is another's; one of its own (`Atlas`) stays. Returns its handle after.
 */
export function setRole(id: string, role: string | null, path = registryPath()): Promise<string> {
  return editRegistry((entries) => {
    const entry = entryOf(entries, id);
    const before = prefixOf(entry.role);
    const name = entry.handle.slice(before.length);
    entry.role = role;
    if (entry.handle.startsWith(before) && /^[A-Z]/.test(name)) {
      const prefix = prefixOf(role);
      let handle = prefix + name;
      for (let i = 2, other; (other = named(entries, handle.toLowerCase())) && other !== entry; i++) handle = `${prefix}${name}${i}`;
      setHandle(entry, handle);
    }
    return entry.handle;
  }, path);
}

/** The registry's agent for a word: its ID, or a name of it in any case. */
export function findEntry(entries: AgentEntry[], word: string): AgentEntry | undefined {
  return entries.find((entry) => entry.id === word) ?? named(entries, word.toLowerCase());
}
