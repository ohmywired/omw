import { callerOf } from '../lib/caller.ts';
import { age, flat, parseOptions, tableLines, type Command } from '../lib/command.ts';
import { memberOf, usesGroups } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { findEntry, readRegistry, type AgentEntry } from '../lib/registry.ts';
import { delivered, inboxRoot, presenceOf, queued, readDraft, spooledAgents, type DeliveryHow, type Message } from '../lib/spool.ts';

/** The messages between agents: what went in and how, what waits and why. */

const USAGE = '[<agent>] [--hours <n>] [--full] [--group <name>]';

/** A message waiting longer than this is a problem. */
const LATE_MS = 10 * 60_000;

/** A message as the log shows it: whether it still waits. */
export interface Logged {
  message: Message;
  waiting: boolean;
}

/** Every message in the spools sent since `since` or still waiting, oldest first, that `keep` keeps. */
export function collect(since: number, keep: (message: Message) => boolean, root = inboxRoot()): Logged[] {
  const log: Logged[] = [];
  for (const spool of spooledAgents(root)) {
    for (const message of queued(spool, root)) if (keep(message)) log.push({ message, waiting: true });
    for (const message of delivered(spool, root)) if (Date.parse(message.at) >= since && keep(message)) log.push({ message, waiting: false });
  }
  return log.sort((a, b) => a.message.at.localeCompare(b.message.at));
}

function senderName(message: Message): string {
  if (message.kind === 'unverified') return `${message.from} (unverified)`;
  return message.kind === 'automation' ? `${message.from} (automation)` : message.from;
}

const HOW: Record<DeliveryHow, string> = { woke: 'woke it', aside: 'mid-turn', plugin: 'taken by a plugin' };

/** How a message went in, or how long it has waited. */
export function deliveryCell(logged: Logged, now: Date): string {
  const sent = Date.parse(logged.message.at);
  if (logged.waiting) return `WAITING ${age(now.getTime() - sent)}`;
  const went = logged.message.delivered;
  if (!went) return 'delivered';
  return `${HOW[went.how]}, +${age(Date.parse(went.at) - sent)}`;
}

/** The log's lines: when, from, to, how it went in, and the text (in full with `full`). */
export function logLines(log: Logged[], entries: AgentEntry[], now: Date, full: boolean): string[] {
  const handles = new Map<string, string>();
  for (const entry of entries) handles.set(entry.id, entry.handle);
  const rows = log.map((logged) => [
    logged.message.at.slice(5, 16).replace('T', ' '),
    senderName(logged.message),
    '->',
    handles.get(logged.message.to) ?? logged.message.to,
    deliveryCell(logged, now),
    full ? '' : flat(logged.message.text, 90),
  ]);
  const lines = tableLines(rows).map((line) => `  ${line}`);
  if (!full) return lines;
  return lines.flatMap((line, i) => [line, ...log[i]!.message.text.trim().split('\n').map((text) => `      ${text}`), '']);
}

/** Why each message late in its queue still waits, with what to do. */
export function problems(log: Logged[], entries: AgentEntry[], now: Date, root = inboxRoot()): string[] {
  const found: string[] = [];
  for (const { message } of log.filter((logged) => logged.waiting)) {
    const waited = now.getTime() - Date.parse(message.at);
    if (waited < LATE_MS) continue;
    const entry = findEntry(entries, message.to);
    const handle = entry?.handle ?? message.to;
    const why = !presenceOf(message.to, root)
      ? `its ${entry?.harness ?? 'process'} is not running; it goes in when that agent starts again`
      : readDraft(message.to, root)?.text.trim()
        ? 'text sits in its input box; it goes in once the box is cleared or left 10 minutes'
        : 'it should have gone in; look at that agent';
    found.push(`${handle}: a message from ${message.from} has waited ${age(waited)}: ${why}.`);
  }
  return found;
}

export const inbox: Command = {
  name: 'inbox',
  summary: 'Shows recent messages in your groups (from a shell, all groups): how each was delivered, what is waiting and why',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, ['hours', 'group'], ['full']);
    if (typeof parsed === 'string' || parsed.rest.length > 1) {
      console.error(`${typeof parsed === 'string' ? `${parsed}. ` : ''}Usage: ${NAME} inbox ${USAGE}`);
      return 1;
    }
    const hours = Number(parsed.options.hours ?? 24);
    if (!(hours > 0)) {
      console.error('--hours needs a positive number.');
      return 1;
    }
    const entries = readRegistry();
    const { entry: me } = callerOf(entries);
    // The groups shown: the one asked for, else the caller's; from a shell, every one.
    const shown = parsed.options.group !== undefined ? [parsed.options.group] : me ? memberOf(me) : null;
    const word = parsed.rest[0];
    const agent = word === undefined ? undefined : findEntry(entries, word);
    if (word !== undefined && !agent) {
      console.error(`No agent named "${word}".`);
      return 1;
    }
    /** The agents in one of the groups shown, by ID. */
    const inShown = new Set<string>();
    if (shown) for (const entry of entries) if (memberOf(entry).some((group) => shown.includes(group))) inShown.add(entry.id);
    const keep = agent
      ? (message: Message) => message.to === agent.id || message.fromId === agent.id
      : shown
        ? (message: Message) => inShown.has(message.to) || (message.fromGroup !== null && shown.includes(message.fromGroup))
        : () => true;
    const now = new Date();
    const log = collect(now.getTime() - hours * 3600_000, keep);
    const whose = agent ? `to or from ${agent.handle}` : !shown ? 'of every group' : me && parsed.options.group === undefined && !usesGroups(shown) ? 'between your agents' : `of ${shown.join(', ')}`;
    console.log(`Messages ${whose}, last ${hours} h, and all still waiting (oldest first; --hours <n>, --full for whole texts)`);
    console.log(log.length ? logLines(log, entries, now, parsed.flags.has('full')).join('\n') : '  none');
    const found = problems(log, entries, now);
    console.log('');
    console.log(found.length ? 'Problems' : 'Problems: none');
    for (const line of found) console.log(`  - ${line}`);
    return 0;
  },
};
