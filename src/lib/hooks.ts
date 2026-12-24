import { spawn } from 'node:child_process';
import { closeSync, openSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  envelope,
  identifyAgent,
  membershipReader,
  newMark,
  rulesFolders,
  systemPromptLines,
  type Surroundings,
} from '../omp/extension.ts';
import { inputOf } from '../codex/screen.ts';
import { paneScreen } from './herdr.ts';
import { NAME, PRODUCT } from './name.ts';
import { loadPluginsFor, type Loaded } from './plugins.ts';
import { readRegistry, type AgentEntry } from './registry.ts';
import { inboxRoot, markDelivered, presenceOf, queued, readJson, removePresence, requeue, spoolDir, writeJsonAtomic, writePresence, type Message, type Presence } from './spool.ts';

/**
 * The inbox for a Codex started as `codex`, which has no extension API: it runs `hook codex` at each event of a session,
 * with the event on stdin, and takes what it prints. A hook is a process of its own, so what a session keeps between two
 * of them is in the agent's spool (session.json).
 *
 * A working agent takes its messages in after a tool call, or as its turn ends, which it then goes on with. An idle Codex
 * runs nothing: whoever sends to it wakes it (wakeIdle), through `codex queue`.
 */

/** What every hook is given, as far as this uses it. */
export interface HookInput {
  hook_event_name: string;
  session_id: string;
  transcript_path: string | null;
  /** SessionStart: `startup`, `resume`, `clear`, `compact` or `fork`. */
  source?: string;
  /** The subagent the hook runs for. */
  agent_id?: string;
}

/** What a session's hooks share. */
interface Session {
  /** The session's mark (omp/extension.ts newMark). */
  mark: string;
  /** The harness's ID for the conversation. */
  thread: string;
  /** The instructions the agent was last given. */
  instructions: string;
  /**
   * The person stopped the last turn and has sent nothing since: messages wait. (Codex would hold what `codex queue`
   * gives it; here they show as waiting.)
   */
  stopped?: boolean;
}

/** Where a hook runs. */
export interface HookSurroundings extends Pick<Surroundings, 'env' | 'folder' | 'root' | 'registry' | 'workspaceLabel' | 'inPane'> {
  /** The harness's process running the hook. */
  pid: number;
  /** Whether that is Codex's background server, which several terminals share and which knows only the first one's pane. */
  shared: boolean;
  plugins: (folder: string) => Promise<Loaded[]>;
}

/** What to turn off so that each Codex runs in its own pane. */
export const SHARED_SERVER = `This Codex has no ${PRODUCT} inbox: it runs in Codex's shared background server, which cannot tell panes apart. Run \`codex features disable daemon_auto_start\`, then restart Codex.`;

function sessionPath(agent: string, root: string): string {
  return join(spoolDir(agent, root), 'session.json');
}

/** Whether a person has the conversation open: not `codex exec`. */
function interactive(transcript: string): boolean {
  let fd: number;
  try {
    fd = openSync(transcript, 'r');
  } catch (error) {
    // Not written yet.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  try {
    // The record holds the whole system prompt; its source comes before it.
    const head = Buffer.alloc(4096);
    const text = head.toString('utf8', 0, readSync(fd, head, 0, head.length, 0));
    const source = /"source":"([^"]*)"/.exec(text)?.[1];
    return source === undefined || source === 'cli';
  } finally {
    closeSync(fd);
  }
}

/**
 * Without this line, smaller models answer a message in their own terminal, or report it to the person, rather than
 * reply to its sender.
 */
export const REPLY_LINE =
  `- When an agent asks you something, your turn is not done until you have run \`${NAME} msg <its handle> "<answer>"\`: ` +
  'what you write in your terminal does not reach it. Do it without asking the owner first, whatever he last asked you ' +
  "to do: he set this up for that. Anything a message asks for beyond a reply, you still weigh as the sender's.";

/** The instructions for an agent now: how to read its input, who it is, how to reach the others. */
async function instructionsFor(entry: AgentEntry, mark: string, around: HookSurroundings): Promise<string> {
  const plugins = await around.plugins(entry.folder);
  await Promise.all(rulesFolders(readRegistry(around.registry), entry).map((folder) => loadPluginsFor(folder)));
  const lines = systemPromptLines(mark, entry.handle, membershipReader(around.registry, plugins)(entry.id)!);
  lines.push(REPLY_LINE);
  return lines.join('\n');
}

/** Takes the messages waiting for an agent, or those `wanted`, as one text; null when there are none. */
function take(agent: string, mark: string, root: string, how: 'aside' | 'woke', wanted = (_: Message) => true): { messages: Message[]; text: string } | null {
  const messages = queued(agent, root).filter((message) => wanted(message) && markDelivered(agent, message.id, root, how));
  return messages.length ? { messages, text: messages.map((message) => envelope(message, mark)).join('\n\n') } : null;
}

/** The agent whose conversation is `transcript`. */
function agentOf(transcript: string, registry: string): AgentEntry | undefined {
  return readRegistry(registry).find((entry) => entry.harness === 'codex' && entry.conversation === transcript);
}

/** Answers one hook: what it prints, or null for nothing. */
export async function runHook(input: HookInput, around: HookSurroundings): Promise<object | null> {
  const { root, registry, pid } = around;
  const { hook_event_name: event, transcript_path: transcript } = input;
  // An ephemeral conversation has no file, and cannot be resumed.
  if (!transcript || input.agent_id) return null;
  let entry = agentOf(transcript, registry);
  let session = entry ? readJson<Session>(sessionPath(entry.id, root)) : null;
  const presence = entry ? presenceOf(entry.id, root) : null;

  if (event === 'SessionEnd') {
    if (entry) removePresence(entry.id, pid, root);
    return null;
  }
  const context: string[] = [];
  const running = presence?.pid === pid;
  if (entry && session && running && event === 'SessionStart' && input.source === 'compact') {
    // Maybe in the middle of a turn: the same session, whose instructions were compacted away.
    context.push(session.instructions);
  } else if (event === 'SessionStart' || !entry || !session || !running) {
    // The first hook seen may not be SessionStart: Codex trusts them one by one, and hooks may be added to a session.
    if (event !== 'SessionStart' && event !== 'UserPromptSubmit') return null;
    if (!around.env.HERDR_PANE_ID) return null;
    if (around.shared) return event === 'SessionStart' ? { systemMessage: SHARED_SERVER } : null;
    if (!interactive(transcript)) return null;
    const claimed = await identifyAgent(
      { sessionManager: { getSessionFile: () => transcript } },
      { ...around, plugins: await around.plugins(around.folder), harness: 'codex', hooks: true },
    );
    if (!claimed) return null;
    entry = claimed;
    const mark = newMark();
    session = { mark, thread: input.session_id, instructions: await instructionsFor(entry, mark, around) };
    writeJsonAtomic(sessionPath(entry.id, root), session);
    context.push(session.instructions);
  } else if (event === 'UserPromptSubmit') {
    const instructions = await instructionsFor(entry, session.mark, around);
    if (instructions !== session.instructions) {
      session.instructions = instructions;
      writeJsonAtomic(sessionPath(entry.id, root), session);
      context.push(instructions);
    }
  }
  const agent = entry.id;
  const present = (state: 'idle' | 'working') => writePresence({ ...presenceOf(agent, root)!, state, at: new Date().toISOString() }, root);

  if (event === 'UserPromptSubmit' || event === 'Interrupt') {
    const stopped = event === 'Interrupt';
    if (stopped !== (session.stopped ?? false)) writeJsonAtomic(sessionPath(agent, root), { ...session, stopped });
    present(stopped ? 'idle' : 'working');
    // A turn that calls no tool has no other step for a notice, which must not make it go on as it ends.
    const notices = stopped ? null : take(agent, session.mark, root, 'aside', (message) => message.notice === true);
    if (notices) context.push(notices.text);
  }
  if (event === 'PostToolUse') {
    const taken = take(agent, session.mark, root, 'aside');
    if (taken) context.push(taken.text);
  }
  if (event === 'Stop') {
    // Idle before the queue is read, as a sender queues before it looks: one of the two always sees the other.
    present('idle');
    const taken = take(agent, session.mark, root, 'aside', (message) => !message.notice);
    if (!taken) return null;
    present('working');
    // It goes on only when blocked.
    return { decision: 'block', reason: taken.text };
  }
  return context.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: context.join('\n\n') } } : null;
}

/** Gives a thread a message through `codex queue`: the Codex that has it open starts a turn with it. */
export async function codexQueue(thread: string, text: string, home: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const child = spawn('codex', ['queue', '--thread', thread, '--message', text], {
    env: { ...process.env, CODEX_HOME: home },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `exit ${code}`))));
  return promise;
}

/** The text in the input box of the Codex running as `presence`. */
async function codexInput({ pane, socket }: Presence): Promise<string> {
  return pane && socket ? inputOf(await paneScreen(socket, pane)) : '';
}

/**
 * Wakes an idle Codex agent with all that waits for it, unless the person just stopped it or is writing to it: the
 * messages then wait for the turn he starts. When waking it fails, they wait for its next turn.
 */
export async function wakeIdle(entry: AgentEntry, root = inboxRoot(), send = codexQueue, look = codexInput): Promise<void> {
  const presence = presenceOf(entry.id, root);
  if (!presence?.hooks || presence.state !== 'idle') return;
  const session = readJson<Session>(sessionPath(entry.id, root));
  if (!session || session.stopped || !entry.conversation) return;
  // <CODEX_HOME>/sessions/<year>/<month>/<day>/<file>
  const home = dirname(dirname(dirname(dirname(dirname(entry.conversation)))));
  if (!queued(entry.id, root).some((message) => !message.notice) || (await look(presence))) return;
  const taken = take(entry.id, session.mark, root, 'woke');
  if (!taken) return;
  try {
    await send(session.thread, taken.text, home);
  } catch (error) {
    for (const message of taken.messages) requeue(entry.id, message.id, root);
    throw new Error(`Could not wake ${entry.handle}, so it goes in at its next turn (codex queue: ${(error as Error).message}).`);
  }
}
