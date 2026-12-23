import { callerOf } from './caller.ts';
import { findEntry, readRegistry, type AgentEntry } from './registry.ts';

/** The agent a command changes. */
export interface Target {
  entries: AgentEntry[];
  /** The agent running the command; undefined from a shell. */
  me: AgentEntry | undefined;
  target: AgentEntry;
}

/** Names and roles that would pass their bearer off as somebody it is not. */
export const RESERVED = /^(owner|user|human|system|automation|unregistered)$/i;

/**
 * The agent `word` names, or the caller for none. An agent changes only itself; from a shell, the owner changes any.
 * Null when there is none it may change, having said why.
 */
export function targetOf(word: string | undefined, usage: string): Target | null {
  const entries = readRegistry();
  const { entry: me, why } = callerOf(entries);
  const target = word === undefined ? me : findEntry(entries, word);
  if (!target) {
    console.error(word === undefined ? `Not running as an agent${why ? `: ${why}` : '.'} Name the agent.\n${usage}` : `No agent named "${word}".`);
    return null;
  }
  if (me && target.id !== me.id) {
    console.error(`Refused: an agent can only change itself. The owner changes ${target.handle} from a shell.`);
    return null;
  }
  return { entries, me, target };
}
