import { callerOf } from '../lib/caller.ts';
import { flat, parseOptions, tableLines, type Command } from '../lib/command.ts';
import { lastWords, type LastWords } from '../lib/conversation.ts';
import { GROUP_NAME, memberOf, usesGroups } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { tilde } from '../lib/paths.ts';
import { readRegistry, type AgentEntry } from '../lib/registry.ts';
import { presenceOf, queuedCount, type Presence } from '../lib/spool.ts';

const USAGE = '[--group <name>] [--all] [--full] [--json]';

/** An agent as the list shows it. */
export interface AgentRow {
  entry: AgentEntry;
  groups: string[];
  presence: Presence | null;
  waiting: number;
  words: LastWords;
}

/** An agent in `agents --json`: a contract (docs/how-it-works.md), which only grows. */
export interface AgentJson {
  id: string;
  handle: string;
  role: string | null;
  groups: string[];
  folder: string;
  harness: string;
  /** Where it runs, or last ran. */
  pane: string | null;
  session: string | null;
  conversation: string | null;
  running: boolean;
  /** Null when it does not run. */
  state: Presence['state'] | null;
  waiting: number;
  lastSaid: LastWords;
}

function asJson({ entry, groups, presence, waiting, words }: AgentRow): AgentJson {
  const { id, handle, role, folder, harness, pane, session, conversation } = entry;
  return {
    id, handle, role, groups, folder, harness, pane, session,
    conversation: conversation ?? null, running: presence !== null, state: presence?.state ?? null, waiting, lastSaid: words,
  };
}

/** What an agent last said, on one line: its recap since its last prompt, else its last reply. */
export function saidCell(words: LastWords, max: number): string {
  if (words.recap) return flat(`recap: ${words.recap}`, max);
  return words.text ? flat(words.text, max) : '-';
}

/** The list's lines: each agent, its groups, folder and state, what waits for it, what it last said (in full with `full`). */
export function rowLines(rows: AgentRow[], me: string | undefined, full: boolean): string[] {
  // Without groups in use, the column would say the same of everyone.
  const grouped = rows.some((row) => usesGroups(row.groups));
  const table = [['AGENT', 'IN', ...(grouped ? ['GROUPS'] : []), 'FOLDER', 'NOW', 'WAITING', 'LAST SAID']];
  for (const row of rows) {
    table.push([
      row.entry.id === me ? `${row.entry.handle} (you)` : row.entry.handle,
      row.entry.harness,
      ...(grouped ? [row.groups.join(',')] : []),
      tilde(row.entry.folder),
      row.presence ? row.presence.state : 'not running',
      String(row.waiting),
      full ? '' : saidCell(row.words, 100),
    ]);
  }
  const lines = tableLines(table).map((line) => `  ${line}`);
  if (!full) return lines;
  const out = [lines[0]!];
  for (let i = 0; i < rows.length; i++) {
    const { text, recap } = rows[i]!.words;
    out.push(lines[i + 1]!);
    for (const part of [recap ? `recap: ${recap}` : null, text]) if (part) for (const line of part.split('\n')) out.push(`      ${line}`);
    out.push('');
  }
  return out;
}

export const agents: Command = {
  name: 'agents',
  summary: 'Lists the agents you share a group with (from a shell, all agents): groups, folder, state, last reply',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, ['group'], ['all', 'full', 'json']);
    if (typeof parsed === 'string' || parsed.rest.length) {
      console.error(`${typeof parsed === 'string' ? `${parsed}. ` : ''}Usage: ${NAME} agents ${USAGE}`);
      return 1;
    }
    const only = parsed.options.group;
    if (only !== undefined && !GROUP_NAME.test(only)) {
      console.error(`Invalid group name "${only}": use lower case letters, digits, - and _.`);
      return 1;
    }
    const entries = readRegistry();
    const { entry: me, why } = callerOf(entries);
    const mine = me ? memberOf(me) : null;
    const json = parsed.flags.has('json');
    if (me && !json) console.log(`You are ${me.handle}${usesGroups(mine!) ? `, in ${mine!.join(', ')}` : ''}.`);
    else if (!me && why) console.error(`Not running as an agent: ${why}`);
    const rows: AgentRow[] = [];
    let resting = 0;
    for (const entry of entries) {
      const groups = memberOf(entry);
      if (only !== undefined ? !groups.includes(only) : mine && !groups.some((group) => mine.includes(group))) continue;
      const presence = presenceOf(entry.id);
      const waiting = queuedCount(entry.id);
      // Agents not running are listed with --all, or while messages wait for them.
      if (!presence && !waiting && !parsed.flags.has('all')) {
        resting++;
        continue;
      }
      const words = entry.conversation ? lastWords(entry.conversation) : { text: null, recap: null };
      rows.push({ entry, groups, presence, waiting, words });
    }
    if (json) {
      console.log(JSON.stringify({ you: me?.id ?? null, agents: rows.map(asJson) }));
      return 0;
    }
    let running = 0;
    for (const row of rows) if (row.presence) running++;
    const whose = only !== undefined ? `The group ${only}` : mine ? (usesGroups(mine) ? 'Agents you share a group with' : 'Agents you can message') : 'Every agent';
    console.log(`${whose}: ${running} running${resting ? `; --all adds ${resting} not running` : ''}`);
    console.log(rows.length ? rowLines(rows, me?.id, parsed.flags.has('full')).join('\n') : '  none');
    return 0;
  },
};
