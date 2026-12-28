import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './paths.ts';
import { PLUGIN_NAME } from './plugins.ts';
import { processStart } from './processes.ts';

/**
 * The agents' inboxes: a spool on disk per agent, named by its ID, which `msg` writes and the omp extension delivers
 * from: to an idle agent when its input is empty (or left), waking it; to a working one at its next step. Next to the
 * queue sits the draft mirror: the agent's input box as a file, readable and settable from outside (`draft`).
 *
 *   <root>/<agent>/queue/<id>.json           waiting, oldest first by name
 *   <root>/<agent>/delivered/<id>.json       moved there on delivery, kept as the record
 *   <root>/<agent>/draft.json                the input box now: {text, version, at}
 *   <root>/<agent>/draft-in.json             a change asked from outside: {id, text, baseVersion, at}
 *   <root>/<agent>/draft-in.rejected.json    why the last one was refused
 *   <root>/<agent>/presence.json             the omp running as this agent now: {id, pid, pane, socket, state, at}
 *   <root>/<agent>/log.jsonl                 what happened besides deliveries
 *
 * Every file is written under a temporary name, then renamed, so a reader never sees half of one.
 */

/**
 * What sent a message, by the way it was sent: `agent`, `msg` run by an agent this tool knows (its bash tool runs in
 * the agent's pane); `automation`, one of the owner's routines (`msg --automation <name>`); `unverified`, anything
 * else (a shell). Nothing that comes through the inbox is ever the owner: a person speaks for himself by typing.
 */
export type Kind = 'agent' | 'automation' | 'unverified';

/** Who sent a message. */
export interface Sender {
  kind: Kind;
  /** An agent's handle (`AgentGeorge`), an automation's name, or what little is known of an unverified sender. */
  from: string;
  /** The sending agent's ID, when it has one. */
  fromId: string | null;
  /** The group the message went through: one the sending agent shares with the recipient; null from a shell or a routine. */
  fromGroup: string | null;
  /** The plugin it came through (its file name without `.ts`): set by the system, never by a sender's text. */
  plugin?: string;
}

export interface Message extends Sender {
  id: string;
  /** The spool it went to: the agent's ID. */
  to: string;
  /** When it was sent, ISO. */
  at: string;
  text: string;
  /** It wakes nobody (`msg --no-wake`): an idle agent gets it once something else starts a turn. */
  notice?: true;
  /** What a plugin reads from it (`msg --data <json>`): the plugins of the recipient's folder see it first. */
  data?: unknown;
  /**
   * How it went in, set by the extension as it delivers: `woke` (an idle agent, as a new message), `aside` (a working
   * agent, at its next step), `plugin` (offered to its plugins first, as it carries data).
   */
  delivered?: { at: string; how: DeliveryHow };
}

export type DeliveryHow = 'woke' | 'aside' | 'plugin';

export interface Draft {
  text: string;
  version: number;
  at: string;
}

export interface DraftIn {
  id: string;
  text: string;
  baseVersion: number;
  at: string;
}

export interface DraftRejected {
  id: string;
  reason: string;
  baseVersion: number;
  version: number;
  at: string;
}

export function inboxRoot(): string {
  return join(stateDir(), 'inbox');
}

/** An ID made safe for a folder name. */
export function agentKey(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '-');
}

export function spoolDir(agent: string, root = inboxRoot()): string {
  return join(root, agentKey(agent));
}

/** Writes JSON under a temporary name in the same folder, then renames it into place. */
export function writeJsonAtomic(path: string, value: unknown): void {
  const temp = join(path, '..', `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
}

/** The JSON in a file, or null when it is not there (or not JSON, which the atomic writes rule out). */
export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

let sequence = 0;

/** A new message's ID: names sort by time (milliseconds, then the order this process made them in). */
function messageId(now: Date): string {
  return [
    String(now.getTime()).padStart(13, '0'),
    String(process.pid).padStart(7, '0'),
    String(sequence++).padStart(6, '0'),
    Math.random().toString(36).slice(2, 8),
  ].join('-');
}

/** Queues a message from one of the owner's routines (`kind: automation`), with data for a plugin and the plugin it is for. */
export function queueAutomation(to: string, routine: string, text: string, data?: unknown, plugin?: string, root = inboxRoot()): Message {
  const sender: Sender = { kind: 'automation', from: routine, fromId: null, fromGroup: null, ...(plugin ? { plugin } : {}) };
  return queueMessage(to, sender, text, root, new Date(), data);
}

/** Queues a message for `to`. Its plugin, if any, must be a plugin's name: it goes in the envelope's tag. */
export function queueMessage(to: string, from: Sender, text: string, root = inboxRoot(), now = new Date(), data?: unknown, notice = false): Message {
  if (from.plugin !== undefined && !PLUGIN_NAME.test(from.plugin)) throw new Error(`Invalid plugin name "${from.plugin}": use lower case letters, digits and -.`);
  const queue = join(spoolDir(to, root), 'queue');
  mkdirSync(queue, { recursive: true });
  const id = messageId(now);
  const message: Message = { id, ...from, to, at: now.toISOString(), text, ...(notice ? { notice } : {}), ...(data === undefined ? {} : { data }) };
  writeJsonAtomic(join(queue, `${id}.json`), message);
  return message;
}

function messagesIn(dir: string): Message[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    .sort()
    .map((name) => readJson<Message>(join(dir, name)))
    .filter((message): message is Message => message !== null);
}

/** How many messages wait for `agent`, without reading them. */
export function queuedCount(agent: string, root = inboxRoot()): number {
  let names: string[];
  try {
    names = readdirSync(join(spoolDir(agent, root), 'queue'));
  } catch {
    return 0;
  }
  let count = 0;
  for (const name of names) if (name.endsWith('.json') && !name.startsWith('.')) count++;
  return count;
}

/** The messages waiting for `agent`, oldest first. */
export function queued(agent: string, root = inboxRoot()): Message[] {
  return messagesIn(join(spoolDir(agent, root), 'queue'));
}

/** The messages delivered to `agent`, oldest first. */
export function delivered(agent: string, root = inboxRoot()): Message[] {
  return messagesIn(join(spoolDir(agent, root), 'delivered'));
}

/**
 * Takes a message for delivery: moved to delivered (the rename decides who gets it, of two at once), then stamped
 * with when and how it goes in. False when another took it, or it is gone.
 */
export function markDelivered(agent: string, id: string, root = inboxRoot(), how?: DeliveryHow, now = new Date()): boolean {
  const dir = spoolDir(agent, root);
  mkdirSync(join(dir, 'delivered'), { recursive: true });
  const path = join(dir, 'delivered', `${id}.json`);
  try {
    renameSync(join(dir, 'queue', `${id}.json`), path);
  } catch {
    return false;
  }
  const message = how ? readJson<Message>(path) : null;
  if (message) writeJsonAtomic(path, { ...message, delivered: { at: now.toISOString(), how } });
  return true;
}

/** Removes a message still waiting for `agent`; false when it was taken, or is gone. */
export function withdraw(agent: string, id: string, root = inboxRoot()): boolean {
  try {
    rmSync(join(spoolDir(agent, root), 'queue', `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

/** Puts a message taken for delivery back in the queue, when delivering it failed. */
export function requeue(agent: string, id: string, root = inboxRoot()): void {
  const dir = spoolDir(agent, root);
  const path = join(dir, 'delivered', `${id}.json`);
  const { delivered: _, ...message } = readJson<Message>(path) ?? ({} as Message);
  if (message.id) writeJsonAtomic(path, message);
  renameSync(path, join(dir, 'queue', `${id}.json`));
}

/** Every agent with a spool. */
export function spooledAgents(root = inboxRoot()): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** A line of an agent's spool log (`log.jsonl`): what happened besides deliveries, for the history. */
export interface LogEntry {
  at: string;
  /** The inbox's own ('outside draft sent untouched', 'woke it again: ...'), or a plugin's. */
  event: string;
  text: string;
  /** The message it is about. */
  message?: string;
}

export function appendLog(agent: string, entry: LogEntry, root = inboxRoot()): void {
  const dir = spoolDir(agent, root);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'log.jsonl'), `${JSON.stringify(entry)}\n`);
}

export function readLog(agent: string, root = inboxRoot()): LogEntry[] {
  try {
    return readFileSync(join(spoolDir(agent, root), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LogEntry);
  } catch {
    return [];
  }
}

/** Whether a process runs (one of another user's counts). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The omp running the extension as an agent: written when it takes on the agent, removed when it ends. */
export interface Presence {
  /** Its spool's name: the agent's ID. */
  id: string;
  pid: number;
  /** The server process that runs this agent's commands, when that is not `pid` (OpenCode). */
  runner?: number;
  /** When `runner` started (`processStart`), where the system says: a pid used again is not it. */
  runnerStarted?: string;
  /** Its inbox is its hooks (hooks.ts): whoever sends to it while it is idle wakes it. */
  hooks?: boolean;
  /** When that process started (processes.ts processStart), where the system says: a pid used again is not it. */
  started?: string;
  /** The herdr pane it runs in, and that herdr session's socket (pane ids are only unique within one). */
  pane: string | null;
  socket: string | null;
  /** Whether a turn runs now. */
  state: 'idle' | 'working';
  at: string;
}

function presencePath(agent: string, root: string): string {
  return join(spoolDir(agent, root), 'presence.json');
}

export function writePresence(presence: Presence, root = inboxRoot()): void {
  mkdirSync(spoolDir(presence.id, root), { recursive: true });
  writeJsonAtomic(presencePath(presence.id, root), presence);
}

/** Removes `pid`'s presence from a spool, leaving one another process wrote since. */
export function removePresence(agent: string, pid: number, root = inboxRoot()): void {
  if (readJson<Presence>(presencePath(agent, root))?.pid === pid) rmSync(presencePath(agent, root), { force: true });
}

/** The omp running the extension as `agent` now, if it still runs: its pid alive, and not used again since. */
export function presenceOf(agent: string, root = inboxRoot()): Presence | null {
  const presence = readJson<Presence>(presencePath(agent, root));
  if (!presence || !alive(presence.pid)) return null;
  return presence.started === undefined || processStart(presence.pid) === presence.started ? presence : null;
}

/** Who messages are from, each once and on one line: `Brie`, `Brie and Gouda`, `Brie, Gouda and 2 more`. */
export function sendersLine(from: string[]): string {
  const senders = [...new Set(from)].map((name) => name.replace(/[\s\p{Cc}]+/gu, ' ').slice(0, 40));
  if (senders.length > 3) return `${senders.slice(0, 2).join(', ')} and ${senders.length - 2} more`;
  return senders.length > 1 ? `${senders.slice(0, -1).join(', ')} and ${senders.at(-1)}` : (senders[0] ?? '');
}

/** The line above the editor while messages wait behind the owner's input. */
export function waitingLine(messages: Pick<Message, 'from'>[]): string {
  const names = sendersLine(messages.map((message) => message.from));
  const count = messages.length === 1 ? '1 message' : `${messages.length} messages`;
  const it = messages.length === 1 ? 'it' : 'them';
  return `${count} from ${names} waiting: send or clear your input to let ${it} in (or leave it untouched for 10 minutes).`;
}

export function draftPaths(agent: string, root = inboxRoot()) {
  const dir = spoolDir(agent, root);
  return {
    draft: join(dir, 'draft.json'),
    draftIn: join(dir, 'draft-in.json'),
    rejected: join(dir, 'draft-in.rejected.json'),
  };
}

/** The live draft of `agent`'s input, as its extension last wrote it. */
export function readDraft(agent: string, root = inboxRoot()): Draft | null {
  return readJson<Draft>(draftPaths(agent, root).draft);
}

/** Asks the extension to set `agent`'s input to `text`, if nobody has typed since `baseVersion`. Returns the request. */
export function requestDraft(agent: string, text: string, baseVersion: number, root = inboxRoot()): DraftIn {
  const paths = draftPaths(agent, root);
  rmSync(paths.rejected, { force: true });
  const request: DraftIn = { id: Math.random().toString(36).slice(2, 10), text, baseVersion, at: new Date().toISOString() };
  writeJsonAtomic(paths.draftIn, request);
  return request;
}
