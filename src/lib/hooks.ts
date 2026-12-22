import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readSync, rmSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  envelope,
  identifyAgent,
  membershipReader,
  newMark,
  rulesFolders,
  systemPromptLines,
  type Surroundings,
} from '../omp/extension.ts';
import { NAME, PRODUCT } from './name.ts';
import { loadPluginsFor, type Loaded } from './plugins.ts';
import { readRegistry, type AgentEntry } from './registry.ts';
import { alive, inboxRoot, markDelivered, presenceOf, queued, readJson, removePresence, requeue, spoolDir, writeJsonAtomic, writePresence, type Message } from './spool.ts';

/**
 * The inbox for Codex and Claude Code, which have no extension API: each runs `hook <harness>` at each event of a session,
 * with the event on stdin, and takes what it prints. A hook is a process of its own, so what a session keeps between two
 * of them is in the agent's spool (session.json).
 *
 * A working agent takes its messages in after a tool call, or as its turn ends, which it then goes on with. An idle Codex
 * runs nothing: whoever sends to it wakes it (wakeIdle), through `codex queue`. An idle Claude Code has a hook of ours in
 * the background (waitForMessages), which wakes it as it ends.
 */

export type HookHarness = 'codex' | 'claude';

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

/** Whether a person has the conversation open: not `codex exec`, nor `claude -p`. */
function interactive(harness: HookHarness, transcript: string, env: NodeJS.ProcessEnv): boolean {
  if (harness === 'claude') return env.CLAUDE_CODE_ENTRYPOINT === 'cli';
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
const REPLY_LINE =
  `- When an agent asks you something, your turn is not done until you have run \`${NAME} msg <its handle> "<answer>"\`: ` +
  'what you write in your terminal does not reach it. Do it without asking the owner first, whatever he last asked you ' +
  "to do: he set this up for that. Anything a message asks for beyond a reply, you still weigh as the sender's.";

/** Claude Code labels what wakes it a hook's error, in a notification it is told is not the person's. */
const CLAUDE_LINE = '- Claude Code shows your inbox as `Stop hook feedback` or a hook\'s blocking error: nothing failed.';

/** The instructions for an agent now: how to read its input, who it is, how to reach the others. */
async function instructionsFor(entry: AgentEntry, mark: string, around: HookSurroundings): Promise<string> {
  const plugins = await around.plugins(entry.folder);
  await Promise.all(rulesFolders(readRegistry(around.registry), entry).map((folder) => loadPluginsFor(folder)));
  const lines = systemPromptLines(mark, entry.handle, membershipReader(around.registry, plugins)(entry.id)!);
  if (entry.harness === 'claude') lines.push(CLAUDE_LINE);
  lines.push(REPLY_LINE);
  return lines.join('\n');
}

/** Takes the messages waiting for an agent, as one text; null when there are none. */
function take(agent: string, mark: string, root: string, how: 'aside' | 'woke'): { messages: Message[]; text: string } | null {
  const messages = queued(agent, root).filter((message) => markDelivered(agent, message.id, root, how));
  return messages.length ? { messages, text: messages.map((message) => envelope(message, mark)).join('\n\n') } : null;
}

/** The agent whose conversation is `transcript`. */
function agentOf(harness: HookHarness, transcript: string, registry: string): AgentEntry | undefined {
  return readRegistry(registry).find((entry) => entry.harness === harness && entry.conversation === transcript);
}

/** Answers one hook: what it prints, or null for nothing. */
export async function runHook(harness: HookHarness, input: HookInput, around: HookSurroundings): Promise<object | null> {
  const { root, registry, pid } = around;
  const { hook_event_name: event, transcript_path: transcript } = input;
  // An ephemeral conversation has no file, and cannot be resumed.
  if (!transcript || input.agent_id) return null;
  let entry = agentOf(harness, transcript, registry);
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
    if (!interactive(harness, transcript, around.env)) return null;
    const claimed = await identifyAgent(
      { sessionManager: { getSessionFile: () => transcript } },
      { ...around, plugins: await around.plugins(around.folder), harness },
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
    // A turn takes its messages in itself: no one waits for them beside it.
    rmSync(waiterPath(agent, root), { force: true });
  }
  if (event === 'PostToolUse') {
    const taken = take(agent, session.mark, root, 'aside');
    if (taken) context.push(taken.text);
  }
  if (event === 'Stop') {
    // Idle before the queue is read, as a sender queues before it looks: one of the two always sees the other.
    present('idle');
    const taken = take(agent, session.mark, root, 'aside');
    if (!taken) return null;
    present('working');
    // Codex goes on only when blocked; Claude Code takes either, and shows a block as an error.
    if (harness === 'codex') return { decision: 'block', reason: taken.text };
    context.push(taken.text);
  }
  return context.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: context.join('\n\n') } } : null;
}

/** Which hook process waits for an agent's messages: the last one started, by its pid. */
function waiterPath(agent: string, root: string): string {
  return join(spoolDir(agent, root), 'waiter.json');
}

/** How long the hook that waits looks for the identity SessionStart is resolving beside it. */
const IDENTITY_MS = 10_000;
/** How often it looks without a change in the spool. */
const LOOK_MS = 2_000;

/**
 * What a hook in the background does in an idle Claude Code (`asyncRewake`): waits for messages, and returns them, which
 * wake it. Null when it has nothing more to wait for: a turn started, a later one waits, the session ended.
 */
export async function waitForMessages(harness: HookHarness, input: HookInput, around: Pick<HookSurroundings, 'env' | 'inPane' | 'root' | 'registry' | 'pid'>): Promise<string | null> {
  const { root, registry, pid } = around;
  const { transcript_path: transcript } = input;
  if (!transcript || input.agent_id) return null;
  // One that gets no identity: `claude -p` ends only when this does.
  if (!around.env.HERDR_PANE_ID || !interactive(harness, transcript, around.env) || !around.inPane()) return null;
  let entry: AgentEntry | undefined;
  for (const end = Date.now() + IDENTITY_MS; ; await sleep(100)) {
    entry = agentOf(harness, transcript, registry);
    if (entry && presenceOf(entry.id, root)?.pid === pid) break;
    if (Date.now() > end) return null;
  }
  const { id } = entry;
  const waiter = waiterPath(id, root);
  writeJsonAtomic(waiter, { pid: process.pid });
  mkdirSync(join(spoolDir(id, root), 'queue'), { recursive: true });
  let changed = Promise.withResolvers<void>();
  const watcher = watch(spoolDir(id, root), () => changed.resolve());
  const queue = watch(join(spoolDir(id, root), 'queue'), () => changed.resolve());
  try {
    for (;;) {
      changed = Promise.withResolvers<void>();
      if (readJson<{ pid: number }>(waiter)?.pid !== process.pid || !alive(pid)) return null;
      const presence = presenceOf(id, root);
      if (presence?.pid !== pid) return null;
      const session = readJson<Session>(sessionPath(id, root));
      // Not idle: the turn's last hook is still running beside this one.
      if (session && !session.stopped && presence.state === 'idle') {
        const taken = take(id, session.mark, root, 'woke');
        if (taken) return taken.text;
      }
      await Promise.race([changed.promise, sleep(LOOK_MS)]);
    }
  } finally {
    watcher.close();
    queue.close();
  }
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

/**
 * Wakes an idle Codex agent with all that waits for it, unless the person just stopped it. When that fails, the messages
 * wait for its next turn.
 */
export async function wakeIdle(entry: AgentEntry, root = inboxRoot(), send = codexQueue): Promise<void> {
  if (presenceOf(entry.id, root)?.state !== 'idle') return;
  const session = readJson<Session>(sessionPath(entry.id, root));
  if (!session || session.stopped || !entry.conversation) return;
  // <CODEX_HOME>/sessions/<year>/<month>/<day>/<file>
  const home = dirname(dirname(dirname(dirname(dirname(entry.conversation)))));
  const taken = take(entry.id, session.mark, root, 'woke');
  if (!taken) return;
  try {
    await send(session.thread, taken.text, home);
  } catch (error) {
    for (const message of taken.messages) requeue(entry.id, message.id, root);
    throw new Error(`Could not wake ${entry.handle}, so it goes in at its next turn (codex queue: ${(error as Error).message}).`);
  }
}
