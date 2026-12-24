import { callerOf, type Caller } from '../lib/caller.ts';
import { parseOptions, type Command } from '../lib/command.ts';
import { DEFAULT_GROUP, GROUP_NAME, memberOf, route, rulesFrom } from '../lib/groups.ts';
import { HARNESSES } from '../lib/harness.ts';
import { wakeIdle } from '../lib/hooks.ts';
import { NAME } from '../lib/name.ts';
import { findEntry, readRegistry, type AgentEntry } from '../lib/registry.ts';
import { presenceOf, queuedCount, queueMessage } from '../lib/spool.ts';

const USAGE = '(<agent> | --group <name>) <text...> [--no-wake] [--automation <name>] [--data <json>]   (or the text on stdin)';

/** Queues a notice for each member of a group but the sender, as the group's rules let it: one refused stops no other. */
function tellGroup(group: string, caller: Caller, entries: AgentEntry[], text: string, data: unknown): number {
  if (caller.entry && !memberOf(caller.entry).includes(group)) {
    console.error(`Not sent: you are not in ${group} (you are in ${memberOf(caller.entry).join(', ')}).`);
    return 1;
  }
  const rules = rulesFrom(entries, [caller.entry?.folder ?? process.cwd()]);
  const told: string[] = [];
  let refused = false;
  for (const to of entries) {
    if (to.id === caller.entry?.id || !memberOf(to).includes(group)) continue;
    const way = route(caller.sender, caller.entry, to, rules, group);
    if ('refused' in way) {
      refused = true;
      console.error(`Not sent to ${to.handle}: ${way.refused}`);
      continue;
    }
    queueMessage(to.id, { ...caller.sender, fromGroup: way.via }, text, undefined, undefined, data, true);
    told.push(to.handle);
  }
  if (!told.length) {
    if (!refused) console.error(`Not sent: ${caller.entry ? 'no other agent' : 'no agent'} is in ${group}.`);
    return 1;
  }
  console.log(`Queued for ${told.length} in ${group}, ${caller.sender.kind} from ${caller.sender.from}: ${told.join(', ')}. Read at their next step; wakes nobody.`);
  return 0;
}

export const msg: Command = {
  name: 'msg',
  summary: 'Messages an agent you share a group with: delivered at its next step, or wakes it if idle (--no-wake: waits for its next turn)',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, ['automation', 'data', 'group'], ['no-wake']);
    if (typeof parsed === 'string') {
      console.error(parsed);
      return 1;
    }
    const { group } = parsed.options;
    const notice = parsed.flags.has('no-wake');
    const words = parsed.rest.slice();
    const target = group === undefined ? words.shift() : undefined;
    if (group === undefined && target === undefined) {
      console.error(`Usage: ${NAME} msg ${USAGE}`);
      return 1;
    }
    if (group !== undefined && !GROUP_NAME.test(group)) {
      console.error(`Invalid group name "${group}": use lower case letters, digits, - and _.`);
      return 1;
    }
    if (group !== undefined && !notice) {
      console.error('Not sent: a message to a whole group needs --no-wake, so that it does not start a turn in each agent.');
      return 1;
    }
    const text = (words.length ? words.join(' ') : process.stdin.isTTY ? '' : await Bun.stdin.text()).trim();
    if (!text) {
      console.error(`Nothing to send. Usage: ${NAME} msg ${USAGE}`);
      return 1;
    }
    let data: unknown;
    if (parsed.options.data !== undefined) {
      try {
        data = JSON.parse(parsed.options.data);
      } catch (error) {
        console.error(`--data needs JSON: ${(error as Error).message}`);
        return 1;
      }
    }
    const entries = readRegistry();
    const caller = callerOf(entries, parsed.options.automation);
    if (parsed.options.automation !== undefined && caller.entry) {
      console.error(`Not sent: --automation is for the owner's routines, and this runs as the agent ${caller.entry.handle}.`);
      return 1;
    }
    if (group !== undefined) {
      const code = tellGroup(group, caller, entries, text, data);
      if (code === 0 && caller.why) console.error(`Sent as unverified, not as an agent: ${caller.why}`);
      return code;
    }
    const to = findEntry(entries, target!);
    if (!to) {
      console.error(`Not sent: no agent named "${target}" (see ${NAME} agents).`);
      return 1;
    }
    if (to.id === caller.entry?.id) {
      console.error(`Not sent: ${to.handle} is you.`);
      return 1;
    }
    const way = route(caller.sender, caller.entry, to, rulesFrom(entries, [caller.entry?.folder ?? process.cwd()]));
    if ('refused' in way) {
      console.error(`Not sent: ${way.refused}`);
      return 1;
    }
    // Counted before: a live inbox may take the message before this line runs.
    const ahead = queuedCount(to.id);
    const message = queueMessage(to.id, { ...caller.sender, fromGroup: way.via }, text, undefined, undefined, data, notice);
    const through = way.via && way.via !== DEFAULT_GROUP ? ` in ${way.via}` : '';
    const queuedFor = `Queued for ${to.handle}, ${message.kind} from ${message.from}${through}${ahead ? `, behind ${ahead} other${ahead === 1 ? '' : 's'}` : ''}`;
    if (!presenceOf(to.id)) console.log(`${queuedFor}. Its ${to.harness} is not running: delivered when it is resumed (${HARNESSES[to.harness]?.resume ?? to.harness}).`);
    else console.log(`${queuedFor}. ${notice ? 'Delivered at its next step; does not wake it.' : 'Delivered at its next step, or wakes it if idle.'}`);
    // The message stays queued: a failure here is no failure to send.
    await wakeIdle(to).catch((error: Error) => console.error(error.message));
    if (caller.why) console.error(`Sent as unverified, not as an agent: ${caller.why}`);
    return 0;
  },
};
