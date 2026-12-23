import type { Command } from '../lib/command.ts';
import { DEFAULT_GROUP, fenced, GROUP_NAME, memberOf, rulesFrom } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { editGroups } from '../lib/registry.ts';
import { targetOf } from '../lib/target.ts';

/**
 * Joins or leaves a group. An agent changes only its own groups, never a closed group's, and an agent in a closed group
 * joins nothing by itself; from a shell, the owner changes any agent's.
 */
export async function changeGroup(args: string[], join: boolean): Promise<number> {
  const verb = join ? 'join' : 'leave';
  const usage = `Usage: ${NAME} ${verb} <group> [<agent>]   (an agent ${verb}s itself; from a shell, name the agent)`;
  if (args.length < 1 || args.length > 2 || args.some((arg) => arg.startsWith('--'))) {
    console.error(usage);
    return 1;
  }
  const [group, word] = args as [string, string | undefined];
  if (!GROUP_NAME.test(group)) {
    console.error(`Invalid group name "${group}": use lower case letters, digits, - and _, starting with a letter.`);
    return 1;
  }
  const found = targetOf(word, usage);
  if (!found) return 1;
  const { entries, me, target } = found;
  if (me) {
    // The rules of the group, as the plugins of this agent's folder and of the group's members say.
    const rules = rulesFrom(entries, [me.folder]);
    if (rules(group).closed) {
      console.error(`Refused: ${group} is closed. Only the owner ${join ? 'adds' : 'removes'} members, from a shell.`);
      return 1;
    }
    const closed = fenced(memberOf(me), rules);
    if (closed) {
      console.error(`Refused: you are in the closed group ${closed}. Only the owner changes your groups.`);
      return 1;
    }
  }
  // Joining records the group even when it is the default one, so it stays when the agent joins another.
  if (join ? target.groups.includes(group) : !memberOf(target).includes(group)) {
    console.log(`${target.handle} ${join ? 'is already' : 'is not'} in ${group}.`);
    return 0;
  }
  if (!join && !target.groups.length) {
    console.log(`${target.handle} is in ${group} because it is in no other group. Joining another group takes it out.`);
    return 0;
  }
  const after = await editGroups(target.id, group, join);
  const now = after?.length ? after.join(', ') : `${DEFAULT_GROUP} (the default)`;
  console.log(`${target.handle} ${join ? 'joined' : 'left'} ${group}. Groups: ${now}.`);
  return 0;
}

export const joinCommand: Command = {
  name: 'join',
  summary: 'Adds an agent (you, if you name none) to a group, made if new; agents sharing one can message each other',
  usage: '<group> [<agent>]',
  run: (args) => changeGroup(args, true),
};
