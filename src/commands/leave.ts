import type { Command } from '../lib/command.ts';
import { changeGroup } from './join.ts';

export const leave: Command = {
  name: 'leave',
  summary: 'Leaves a group (an agent leaves itself; from a shell, name the agent); an agent in no group is in the default one',
  usage: '<group> [<agent>]',
  run: (args) => changeGroup(args, false),
};
