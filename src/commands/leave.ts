import type { Command } from '../lib/command.ts';
import { changeGroup } from './join.ts';

export const leave: Command = {
  name: 'leave',
  summary: 'Takes an agent (you, if you name none) out of a group',
  usage: '<group> [<agent>]',
  run: (args) => changeGroup(args, false),
};
