import { callerOf } from '../lib/caller.ts';
import { tableLines, type Command } from '../lib/command.ts';
import { DEFAULT_GROUP, memberOf, rulesFrom } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { readRegistry } from '../lib/registry.ts';
import { presenceOf } from '../lib/spool.ts';

export const groups: Command = {
  name: 'groups',
  summary: 'Lists the groups: running and total agents, and their rules',
  usage: '',
  async run(args) {
    if (args.length) {
      console.error(`Usage: ${NAME} groups`);
      return 1;
    }
    const entries = readRegistry();
    const { entry: me } = callerOf(entries);
    const mine = me ? memberOf(me) : [];
    const rules = rulesFrom(entries, [me?.folder ?? process.cwd()]);
    /** Per group: its agents running, and in all. */
    const counts = new Map<string, { running: number; all: number }>([[DEFAULT_GROUP, { running: 0, all: 0 }]]);
    for (const entry of entries) {
      const live = presenceOf(entry.id) !== null;
      for (const name of memberOf(entry)) {
        let count = counts.get(name);
        if (!count) counts.set(name, (count = { running: 0, all: 0 }));
        count.all++;
        if (live) count.running++;
      }
    }
    const table = [['GROUP', 'RUNNING', 'AGENTS', 'SETTINGS']];
    for (const [name, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
      const group = rules(name);
      const settings: string[] = [];
      if (name === DEFAULT_GROUP) settings.push('default');
      if (group.closed) settings.push('closed');
      if (group.policy) settings.push('policy by role');
      if (group.context) settings.push('context');
      if ((group.policy?.unverified ?? group.unverified) === 'refuse') settings.push('refuses shells');
      table.push([mine.includes(name) ? `${name} (yours)` : name, String(count.running), String(count.all), settings.join(', ') || '-']);
    }
    console.log(tableLines(table).map((line) => `  ${line}`).join('\n'));
    console.log(`\nJoin one: ${NAME} join <group>. Rules come from plugins in .agents/${NAME}/plugins/.`);
    return 0;
  },
};
