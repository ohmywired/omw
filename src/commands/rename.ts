import type { Command } from '../lib/command.ts';
import { NAME } from '../lib/name.ts';
import { rename as renameEntry } from '../lib/registry.ts';
import { RESERVED, targetOf } from '../lib/target.ts';

/** What a person or an agent may choose as a name: an ID has a `_`, so no name reads as one. */
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/i;

export const rename: Command = {
  name: 'rename',
  summary: 'Renames an agent (yourself, if you name none); its old name still reaches it',
  usage: '[<agent>] <name>',
  async run(args) {
    const usage = `Usage: ${NAME} rename ${this.usage}`;
    const name = args.at(-1);
    if (!name || args.length > 2 || args.some((arg) => arg.startsWith('--'))) {
      console.error(usage);
      return 1;
    }
    if (!AGENT_NAME.test(name) || RESERVED.test(name)) {
      console.error(`Invalid name "${name}": ${RESERVED.test(name) ? 'it would pass for somebody else.' : 'use letters, digits and -, starting with a letter, 32 at most.'}`);
      return 1;
    }
    const found = targetOf(args.length === 2 ? args[0] : undefined, usage);
    if (!found) return 1;
    const { handle } = found.target;
    await renameEntry(found.target.id, name);
    console.log(handle === name ? `Already ${name}.` : `${handle} is now ${name}.`);
    return 0;
  },
};
