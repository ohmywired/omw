import {
  createInbox,
  identifyAgent,
  membershipReader,
  rulesFolders,
  type InboxContext,
  type InboxPi,
  type Surroundings,
} from '../omp/extension.ts';
import { workspaceLabel } from './herdr.ts';
import { REPLY_LINE } from './hooks.ts';
import { loadPluginsFor, type Loaded } from './plugins.ts';
import { inHerdrPane } from './processes.ts';
import { readRegistry, registryPath, setConversation } from './registry.ts';
import { inboxRoot } from './spool.ts';

/**
 * omp's inbox (../omp/extension.ts) for a harness driven through its own runtime: Claude Code through a mod
 * (../claude/), Codex through its app server (../codex/), OpenCode through its TUI and server plugins (../opencode/).
 * The harness's side says what happens in the session, in the calls below; this keeps what the inbox and its plugins
 * ask about at any moment (idle, the input box), and hands them the same events and context as omp does.
 */

/** `wake`: starts a turn on an idle agent; `aside`: goes in the running turn at its next step; `notice`: goes with its next request, and starts no turn. */
export type Submit = 'wake' | 'aside' | 'notice';

/** What the harness's side does when asked. Each rejects when the harness refuses. */
export interface Remote {
  /** Gives the agent `text`; resolves once it is in. */
  submit(text: string, how: Submit): Promise<void>;
  /** Stops the turn in progress. */
  abort(): Promise<void>;
  /** Compacts the conversation; resolves once it stands, after Bridge.compacted. */
  compact(instructions: string): Promise<void>;
  /** Replaces the text in the input box, where it can be reached. */
  fill?(text: string): void;
  /** Reads the input box, where the harness does not say when it changes (undefined when hidden): asked only while something waits to go in. */
  look?(): Promise<string | undefined>;
  /** Who the agent is, shown quietly. */
  status(text: string | undefined): void;
  /** What the person should see now, by the input box (a message waits); undefined takes it away. */
  line(text: string | undefined): void;
  /** Shows the person one line, once. */
  notify(text: string): void;
  /** The instructions of the agent, whenever they change. */
  instruct(lines: string): void;
}

export interface BridgeOptions {
  harness: string;
  remote: Remote;
  /** The harness's process: the agent runs for as long as it does. */
  pid: number;
  /** The server process that runs this agent's commands, when that is not `pid` (OpenCode). */
  runner?: number;
  /** The conversation open now, its file. */
  conversation: string | undefined;
  folder: string;
  /** Whether it runs in its herdr pane. */
  inPane?: () => boolean;
  /** For tests. */
  surroundings?: Partial<Surroundings>;
  timers?: boolean;
}

/** What the harness's side tells the inbox. */
export interface Bridge {
  /** Finds who the agent is; false when it is none (outside herdr, kept out by a plugin). */
  start(): Promise<boolean>;
  turnStarted(): Promise<void>;
  /** `stopped`: by a person or by us, before it was done. */
  turnEnded(stopped: boolean): Promise<void>;
  /** The person sent something. */
  typed(text: string): Promise<void>;
  /** The input box holds `text` now, or `undefined` when an overlay hides it. */
  edited(text: string | undefined): void;
  /** The conversation was compacted, whoever asked, with its size before where the harness says. */
  compacted(tokensBefore: number | undefined): Promise<void>;
  /** Another conversation is open (/clear, /resume). */
  opened(file: string): Promise<void>;
  stop(): Promise<void>;
}

/** How often the input box is looked at, and how long a look holds. */
const LOOK_MS = 500;
const SEEN_MS = 1500;

/** What the bridge tells the inbox of an aside the harness took in. */
interface TakenIn {
  text: string;
}

export function createBridge(options: BridgeOptions): Bridge {
  const { remote, pid, folder } = options;
  const handlers = new Map<string, ((event: unknown, ctx: InboxContext) => unknown)[]>();
  const statuses = new Map<string, string>();
  const lines = new Map<string, string>();
  let { conversation } = options;
  let idle = true;
  let editor = '';
  let instructions = '';
  let seenAt = 0;
  let looker: ReturnType<typeof setInterval> | undefined;

  /** Puts one part of a line in place, or takes it out; returns the whole line. */
  function part(parts: Map<string, string>, key: string, text: string | undefined): string | undefined {
    if (text === undefined) parts.delete(key);
    else parts.set(key, text);
    return parts.size ? [...parts.values()].join(' · ') : undefined;
  }

  const ctx: InboxContext = {
    hasUI: true,
    mode: 'tui',
    isIdle: () => idle,
    abort: () => void remote.abort().catch(failed),
    compact: (text) => remote.compact(text),
    sessionManager: { getSessionFile: () => conversation },
    ui: {
      getEditorText: () => editor,
      setEditorText(text) {
        editor = text;
        remote.fill?.(text);
      },
      setWidget: (key, content) => remote.line(part(lines, key, content?.join(' '))),
      setStatus: (key, text) => remote.status(part(statuses, key, text)),
      notify: (message) => remote.notify(message),
    },
  };

  function failed(error: Error) {
    remote.notify(error.message);
  }

  async function emit(event: string, value: unknown = {}): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(await handler(value, ctx));
    return results;
  }

  const pi: InboxPi = {
    on(event, handler) {
      const known = handlers.get(event);
      if (known) known.push(handler);
      else handlers.set(event, [handler]);
    },
    async sendUserMessage(text, how) {
      const aside = how?.deliverAs === 'aside';
      await remote.submit(text, how?.notice ? 'notice' : aside ? 'aside' : 'wake');
      const taken: TakenIn = { text };
      if (aside) await emit('message_start', taken);
    },
  };

  /** Gives the harness the agent's instructions, when they are not what it has. */
  async function instruct() {
    const lines: string[] = [];
    for (const result of await emit('before_agent_start', { systemPrompt: [] })) {
      if (!result || typeof result !== 'object' || !('systemPrompt' in result) || !Array.isArray(result.systemPrompt)) continue;
      for (const line of result.systemPrompt) lines.push(line);
    }
    if (lines.length) lines.push(REPLY_LINE);
    const text = lines.join('\n');
    if (text === instructions) return;
    instructions = text;
    remote.instruct(text);
  }

  /** Its folder's, loaded as it starts; or a test's. */
  const plugins: Loaded[] = options.surroundings?.plugins ?? [];
  const around: Surroundings = {
    env: process.env,
    folder,
    root: inboxRoot(),
    registry: registryPath(),
    plugins,
    workspaceLabel,
    inPane: options.inPane ?? (() => inHerdrPane(pid)),
    harness: options.harness,
    pid,
    runner: options.runner,
    ...options.surroundings,
  };
  const inbox = createInbox(pi, {
    async identify(context) {
      if (!options.surroundings?.plugins) plugins.push(...(await loadPluginsFor(folder)));
      const agent = await identifyAgent(context, around);
      if (agent) await Promise.all(rulesFolders(readRegistry(around.registry), agent).map((other) => loadPluginsFor(other)));
      return agent;
    },
    membership: membershipReader(around.registry, plugins),
    plugins,
    root: around.root,
    timers: options.timers,
    pid,
    runner: around.runner,
    pane: around.env.HERDR_PANE_ID ?? null,
    socket: around.env.HERDR_SOCKET_PATH ?? null,
    record: (id, file) => setConversation(id, file, around.registry),
    takenIn(event) {
      // Only sendUserMessage above emits it.
      const { text } = event as TakenIn;
      return text;
    },
    // The harness takes nothing of ours after Esc, until the person sends something.
    stoppedMs: Infinity,
    changed: () => void instruct().catch(failed),
    seen: remote.look && (() => Date.now() - seenAt < SEEN_MS),
  });

  let looking = false;
  /** Reads the input box while something waits for it to be free. */
  async function look() {
    if (looking || !idle || !inbox.wants()) return;
    looking = true;
    try {
      const read = await remote.look!();
      if (read === undefined) {
        seenAt = 0;
        return;
      }
      editor = read;
      seenAt = Date.now();
    } catch (error) {
      failed(error as Error);
    } finally {
      looking = false;
    }
  }

  return {
    async start() {
      await emit('session_start');
      await inbox.started;
      await instruct();
      if (remote.look && instructions && options.timers !== false) looker = setInterval(() => void look(), LOOK_MS);
      return instructions !== '';
    },
    async turnStarted() {
      idle = false;
      await emit('agent_start');
    },
    async turnEnded(stopped) {
      if (stopped) await emit('message_end', { message: { role: 'assistant', stopReason: 'aborted' } });
      idle = true;
      await emit('agent_end');
    },
    async typed(text) {
      await emit('input', { text, source: 'interactive' });
    },
    edited(text) {
      if (text === undefined) seenAt = 0;
      else editor = text;
    },
    async compacted(tokensBefore) {
      await emit('session_compact', { compactionEntry: { tokensBefore } });
    },
    async opened(file) {
      conversation = file;
      idle = true;
      await emit('session_switch');
    },
    async stop() {
      clearInterval(looker);
      await emit('session_shutdown');
    },
  };
}
