import { NAME } from './name.ts';
import { pluginsFor, type GroupRules } from './plugins.ts';
import type { AgentEntry } from './registry.ts';
import type { Sender } from './spool.ts';

/**
 * Groups: the agents that talk to each other. An agent is in the groups it joined (`join`, by itself or by the owner),
 * or a plugin put it in as it was minted, whatever folder it works in; in none, it is in the default group. Two agents
 * may message each other when they share a group, as that group's rules let them: anyone to anyone, unless a plugin
 * gives the group a policy (roles and routes). A group exists once an agent is in it; its rules come from the plugins
 * of its members' folders (plugins.ts). This is focus, not security: every agent runs as the owner.
 */

/** The group of an agent in no other. */
export const DEFAULT_GROUP = 'personal';

/** What a group's name may be: lower case letters, digits, - and _, starting with a letter. */
export const GROUP_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

const NO_GROUP: string[] = [DEFAULT_GROUP];

/** The groups an agent is in: those it joined, else the default group. */
export function memberOf(entry: Pick<AgentEntry, 'groups'>): string[] {
  return entry.groups.length ? entry.groups : NO_GROUP;
}

/** Whether these are groups to speak of: an agent in the default one alone uses none, and nobody is told of it. */
export function usesGroups(groups: string[]): boolean {
  return groups.length !== 1 || groups[0] !== DEFAULT_GROUP;
}

/** A group's rules. */
export type RulesOf = (group: string) => GroupRules;

const NO_RULES: GroupRules = {};

/**
 * A group's rules, as the first plugin naming it says: looked for from `folders` first (the caller's own), then from
 * its members' folders. Each group is looked up once.
 */
export function rulesFrom(entries: AgentEntry[], folders: string[]): RulesOf {
  const memo = new Map<string, GroupRules>();
  const find = (folder: string, group: string) => {
    for (const { plugin } of pluginsFor(folder)) {
      const rules = plugin.groups?.[group];
      if (rules) return rules;
    }
    return undefined;
  };
  return (group) => {
    let rules = memo.get(group);
    if (rules) return rules;
    const seen = new Set<string>();
    for (const folder of folders) {
      seen.add(folder);
      rules = find(folder, group);
      if (rules) break;
    }
    if (!rules) {
      for (const entry of entries) {
        if (seen.has(entry.folder) || !memberOf(entry).includes(group)) continue;
        seen.add(entry.folder);
        rules = find(entry.folder, group);
        if (rules) break;
      }
    }
    memo.set(group, rules ?? NO_RULES);
    return rules ?? NO_RULES;
  };
}

/** Whether an agent in `groups` is fenced: in a closed group, so only the owner changes its groups. */
export function fenced(groups: string[], rules: RulesOf): string | undefined {
  for (const group of groups) if (rules(group).closed) return group;
  return undefined;
}

/** The role an agent counts as in a policy. */
export function roleOf(entry: Pick<AgentEntry, 'role'>): string {
  return entry.role || 'unregistered';
}

function asRole(name: string): string {
  return name === 'automation' ? 'an automation' : name === 'unregistered' ? 'an agent with no role' : `a ${name}`;
}

/** Why one group does not carry a message from `from` (as `role`) to `to`, or null when it does. */
function groupRefusal(group: string, rules: GroupRules, from: Sender, role: string, to: AgentEntry): string | null {
  const { policy } = rules;
  if (from.kind === 'unverified') {
    if ((policy?.unverified ?? rules.unverified ?? 'deliver') === 'deliver') return null;
    return `${group} accepts messages only from its agents and the owner's routines, not from ${from.from}.`;
  }
  if (!policy) return null;
  const allowed = policy.routes[role] ?? [];
  const target = roleOf(to);
  if (allowed.includes(target)) return null;
  return `in ${group}, ${asRole(role)} may message ${allowed.length ? `only ${allowed.join(', ')}` : 'nobody'}, and ${to.handle} is ${asRole(target)}.`;
}

/** How a message may go: through a group the two share (null for a sender in no group), or why it may not. */
export type Route = { via: string | null } | { refused: string };

/**
 * Whether a message may go from `from` (with the sending agent's entry, if an agent) to `to`. An agent reaches the
 * agents it shares a group with, as one of those groups lets it; a shell or one of the owner's routines, any agent one
 * of whose groups takes it. With `within`, a group both are in, only that one counts.
 */
export function route(from: Sender, fromEntry: AgentEntry | undefined, to: AgentEntry, rules: RulesOf, within?: string): Route {
  const theirs = within === undefined ? memberOf(to) : [within];
  const mine = from.kind === 'agent' && fromEntry ? memberOf(fromEntry) : null;
  const role = from.kind === 'automation' ? 'automation' : fromEntry ? roleOf(fromEntry) : 'unregistered';
  let refused: string | null = null;
  for (const group of theirs) {
    if (mine && !mine.includes(group)) continue;
    refused = groupRefusal(group, rules(group), from, role, to);
    if (refused === null) return { via: mine ? group : null };
  }
  if (refused !== null) return { refused };
  // An agent that shares no group with the recipient.
  const closed = fenced(theirs, rules);
  const mineClosed = fenced(mine!, rules);
  const how = closed
    ? `${closed} is closed: only the owner can add you to it.`
    : mineClosed
      ? `You are in the closed group ${mineClosed}: only the owner can add you to another.`
      : `To reach it, join one of its groups (${NAME} join ${theirs[0]}).`;
  return { refused: `you share no group with ${to.handle} (it is in ${theirs.join(', ')}; you are in ${mine!.join(', ')}). ${how}` };
}
