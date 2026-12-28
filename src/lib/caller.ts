import { dirname } from 'node:path';
import { sessionOfSocketPath } from './herdr.ts';
import { envVar } from './name.ts';
import { tilde } from './paths.ts';
import { processStart, runsWithin } from './processes.ts';
import { findEntry, type AgentEntry } from './registry.ts';
import { alive, inboxRoot, presenceOf, type Presence, type Sender } from './spool.ts';
import { readSessionRecord } from '../opencode/channel.ts';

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

/** The OpenCode pane agent owning `sessionID` (or its parent session, for a subagent). */
function agentOfOpencode(entries: AgentEntry[], sessionID: string, root: string): AgentEntry | undefined {
  const owner = readSessionRecord(sessionID, dirname(root), root)?.agentId;
  return owner ? findEntry(entries, owner) : undefined;
}

/** The live OpenCode server pid recorded on `presence`, checked against pid reuse where the system reports start times. */
function runnerPidOf(presence: Presence | null): number | undefined {
  const runner = presence?.runner;
  if (!runner || !alive(runner)) return undefined;
  if (presence.runnerStarted && (processStart(runner) ?? presence.runnerStarted) !== presence.runnerStarted) return undefined;
  return runner;
}

/**
 * Who is running this, by how it runs: an agent, when it runs within that agent's harness (its bash tool), the agent
 * named by `OPENCODE_SESSION_ID`, by the `OMW_AGENT_ID` it was started with, or by its herdr pane; else one of the
 * owner's routines, named (`--automation`); else unverified, a shell, with the folder it runs in. `OPENCODE_SESSION_ID`
 * is checked first and alone uses `presence.runner`, so commands under OpenCode's shared server cannot pass for another
 * pane's agent through `OMW_AGENT_ID` or `HERDR_PANE_ID`. Never the owner: a person speaks for himself by typing into
 * the agent.
 */
export function callerOf(
  entries: AgentEntry[],
  automation?: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  root = inboxRoot(),
): Caller {
  const opencode = env.OPENCODE_SESSION_ID;
  const given = env[envVar('AGENT_ID')];
  const pane = env.HERDR_PANE_ID;
  const socket = env.HERDR_SOCKET_PATH;
  const state = dirname(root);
  const named = opencode
    ? agentOfOpencode(entries, opencode, root)
    : given
      ? findEntry(entries, given)
      : pane && socket
        ? agentInPane(entries, pane, socket, root)
        : undefined;
  const presence = named ? presenceOf(named.id, root) : null;
  const pid = opencode ? runnerPidOf(presence) : presence?.pid;
  if (named && pid && runsWithin(pid)) return { sender: { kind: 'agent', from: named.handle, fromId: named.id, fromGroup: null }, entry: named };
  if (automation) return { sender: { kind: 'automation', from: automation, fromId: null, fromGroup: null }, entry: undefined };
  const from = pane ? `pane ${pane} (${tilde(cwd)})` : `shell (${tilde(cwd)})`;
  const shownState = tilde(state);
  const why = !named
    ? opencode
      ? `OPENCODE_SESSION_ID=${opencode} matches no agent in ${shownState}.`
      : given
        ? `${envVar('AGENT_ID')}=${given} matches no agent in ${shownState}.`
        : pane
          ? `no agent in ${shownState} runs in herdr pane ${pane}.`
          : undefined
    : pid
      ? `${named.handle} is pid ${pid}, and this command is not running under it.`
      : `${named.handle}'s ${named.harness} is not running.`;
  return { sender: { kind: 'unverified', from, fromId: null, fromGroup: null }, entry: undefined, why };
}
