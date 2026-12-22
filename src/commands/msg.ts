import { callerOf } from '../lib/caller.ts';
import { parseOptions, type Command } from '../lib/command.ts';
import { route, rulesFrom } from '../lib/groups.ts';
import { HARNESSES } from '../lib/harness.ts';
import { wakeIdle } from '../lib/hooks.ts';
import { NAME } from '../lib/name.ts';
import { findEntry, readRegistry } from '../lib/registry.ts';
import { presenceOf, queuedCount, queueMessage } from '../lib/spool.ts';

const USAGE = '<agent> <text...> [--automation <name>] [--data <json>]   (or the text on stdin)';

export const msg: Command = {
  name: 'msg',
  summary: 'Messages an agent you share a group with: delivered at its next step, or wakes it if idle',
  usage: USAGE,
  async run(args) {
    const parsed = parseOptions(args, ['automation', 'data']);
    if (typeof parsed === 'string' || parsed.rest.length === 0) {
      console.error(typeof parsed === 'string' ? parsed : `Usage: ${NAME} msg ${USAGE}`);
      return 1;
    }
    const [target, ...words] = parsed.rest as [string, ...string[]];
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
    const to = findEntry(entries, target);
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
    const message = queueMessage(to.id, { ...caller.sender, fromGroup: way.via }, text, undefined, undefined, data);
    const through = way.via ? ` in ${way.via}` : '';
    const queuedFor = `Queued for ${to.handle}, ${message.kind} from ${message.from}${through}${ahead ? `, behind ${ahead} other${ahead === 1 ? '' : 's'}` : ''}`;
    if (presenceOf(to.id)) console.log(`${queuedFor}. Delivered at its next step, or wakes it if idle.`);
    else console.log(`${queuedFor}. Its ${to.harness} is not running: delivered when it is resumed (${HARNESSES[to.harness]?.resume ?? to.harness}).`);
    if (HARNESSES[to.harness]?.senderWakes) {
      // The message stays queued: a failure here is no failure to send.
      await wakeIdle(to).catch((error: Error) => console.error(error.message));
    }
    if (caller.why) console.error(`Sent as unverified, not as an agent: ${caller.why}`);
    return 0;
  },
};
