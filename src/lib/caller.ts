import { dirname } from 'node:path';
import { sessionOfSocketPath } from './herdr.ts';
import { envVar } from './name.ts';
import { tilde } from './paths.ts';
import { runsWithin } from './processes.ts';
import { findEntry, type AgentEntry } from './registry.ts';
import { inboxRoot, presenceOf, type Sender } from './spool.ts';

/** Who runs a command: the sender a message from it carries, and its agent's entry if it is one. */
export interface Caller {
  sender: Sender;
  entry: AgentEntry | undefined;
  /** Why a command run in a herdr pane, or with an agent ID, is no agent: what a confused agent needs to see. */
  why?: string;
}

/**
 * The agent running live in a herdr pane: among the registry's agents last seen in that pane of that session (one,
 * mostly), the one whose omp runs there now.
 */
export function agentInPane(entries: AgentEntry[], pane: string, socket: string, root = inboxRoot()): AgentEntry | undefined {
  const session = sessionOfSocketPath(socket);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.pane !== pane || entry.session !== session) continue;
    const presence = presenceOf(entry.id, root);
    if (presence?.pane === pane && presence.socket === socket) return entry;
  }
  return undefined;
}

/**
 * Who is running this, by how it runs: an agent, when it runs within that agent's omp (its bash tool), the agent named
 * by the omp's herdr pane or by the `OMW_AGENT_ID` it was started with; else one of the owner's routines, named
 * (`--automation`); else unverified, a shell, with the folder it runs in. An agent never passes for a routine. A process
 * that only inherited a pane's variables (an omp opened from it in another terminal window, and its shell) is not that
 * pane's agent. Never the owner: a person speaks for himself by typing into the agent.
 */
export function callerOf(
  entries: AgentEntry[],
  automation?: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  root = inboxRoot(),
): Caller {
  const given = env[envVar('AGENT_ID')];
  const pane = env.HERDR_PANE_ID;
  const socket = env.HERDR_SOCKET_PATH;
  const named = given ? findEntry(entries, given) : pane && socket ? agentInPane(entries, pane, socket, root) : undefined;
  const pid = named ? presenceOf(named.id, root)?.pid : undefined;
  if (named && pid && runsWithin(pid)) return { sender: { kind: 'agent', from: named.handle, fromId: named.id, fromGroup: null }, entry: named };
  if (automation) return { sender: { kind: 'automation', from: automation, fromId: null, fromGroup: null }, entry: undefined };
  const from = pane ? `pane ${pane} (${tilde(cwd)})` : `shell (${tilde(cwd)})`;
  const state = tilde(dirname(root));
  const why = !named
    ? given
      ? `${envVar('AGENT_ID')}=${given} matches no agent in ${state}.`
      : pane
        ? `no agent in ${state} runs in herdr pane ${pane}.`
        : undefined
    : pid
      ? `${named.handle} is pid ${pid}, and this command is not running under it.`
      : `${named.handle}'s ${named.harness} is not running.`;
  return { sender: { kind: 'unverified', from, fromId: null, fromGroup: null }, entry: undefined, why };
}
