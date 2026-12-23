import type { Command } from '../lib/command.ts';
import { GROUP_NAME, memberOf, rulesFrom } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { setRole } from '../lib/registry.ts';
import { RESERVED, targetOf } from '../lib/target.ts';

const NONE = 'none';

export const role: Command = {
  name: 'role',
  summary: `Sets an agent's role (yours, if you name none), such as reviewer; ${NONE} clears it`,
  usage: `<role>|${NONE} [<agent>]`,
  async run(args) {
    const usage = `Usage: ${NAME} role ${this.usage}`;
    const [word, agent] = args;
    if (!word || args.length > 2 || args.some((arg) => arg.startsWith('--'))) {
      console.error(usage);
      return 1;
    }
    if (!GROUP_NAME.test(word) || RESERVED.test(word)) {
      console.error(`Invalid role "${word}": ${RESERVED.test(word) ? 'it would pass for somebody else.' : 'use lower case letters, digits, - and _, starting with a letter.'}`);
      return 1;
    }
    const found = targetOf(agent, usage);
    if (!found) return 1;
    const { entries, me, target } = found;
    if (me) {
      // Roles decide who may message whom there: an agent does not give itself the right.
      const rules = rulesFrom(entries, [me.folder]);
      const group = memberOf(me).find((name) => rules(name).closed || rules(name).policy);
      if (group) {
        console.error(`Refused: ${group} has rules. Only the owner changes your role, from a shell.`);
        return 1;
      }
    }
    const handle = await setRole(target.id, word === NONE ? null : word);
    console.log(`${target.handle}${handle === target.handle ? '' : ` is now ${handle}`}: ${word === NONE ? 'no role' : `role ${word}`}.`);
    return 0;
  },
};
