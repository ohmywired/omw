import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createBridge, type Bridge, type Remote } from '../lib/bridge.ts';
import { paneScreen } from '../lib/herdr.ts';
import { envVar, NAME } from '../lib/name.ts';
import { stateDir } from '../lib/paths.ts';
import { inHerdrPane, innermost } from '../lib/processes.ts';
import { alive } from '../lib/spool.ts';
import { inputOf } from './screen.ts';

/**
 * Codex with the whole inbox (`codex`, the command): an app server of its own, Codex's terminal attached to it, and
 * the inbox attached beside it as a second client. What it learns of the conversation comes from the status each client
 * hears of every thread, then a read of its last turn: it subscribes to none, so no approval is ever asked of it.
 */

/** Set for the app server started here: Codex's hooks, which it runs, leave the agent to this. */
export const LAUNCHED = envVar('CODEX');

/** What opens no conversation in the terminal, and runs as it is: Codex's subcommands but `resume` and `fork`. */
const PLAIN = [
  'agents', 'app-server', 'apply', 'archive', 'cloud', 'completion', 'debug', 'delete', 'doctor', 'e', 'exec', 'exec-server', 'features', 'help',
  'login', 'logout', 'mcp', 'mcp-server', 'migrate-nfs-db', 'migrate-rollouts', 'plugin', 'queue', 'remote-control', 'review', 'sandbox',
  'unarchive', 'update', '-h', '--help', '-V', '--version', '--remote',
];
/** Options that take a value and that the app server must be given too: it runs the conversation. */
const SERVER_OPTIONS = ['-c', '--config', '--enable', '--disable'];

const START_MS = 15_000;

interface Thread {
  id: string;
  ephemeral: boolean;
  parentThreadId: string | null;
  path: string | null;
  cwd: string;
  status: { type: string };
}

interface Turn {
  id: string;
  status: 'completed' | 'interrupted' | 'failed' | 'inProgress';
  items: { type: string; clientId?: string | null; content?: { type: string; text?: string }[] }[];
}

/** What a notification says, as far as this reads it. */
interface Heard {
  threadId?: string;
  thread?: Thread;
  status?: { type: string };
}

/** What of the app server's protocol this uses: each call's answer. */
interface Calls {
  initialize: unknown;
  'thread/read': { thread: Thread };
  'thread/turns/list': { data: Turn[] };
  'thread/items/list': { data: { turnId: string; item: { type: string } }[] };
  'thread/inject_items': unknown;
  'thread/compact/start': unknown;
  'turn/start': unknown;
  'turn/steer': unknown;
  'turn/interrupt': unknown;
}

export interface Client {
  call<Method extends keyof Calls>(method: Method, params: object): Promise<Calls[Method]>;
  close(): void;
}

/** Connects to an app server; `hear` is given each notification. */
export async function connect(socket: string, hear: (method: string, params: Heard) => void): Promise<Client> {
  const ws = new WebSocket(`ws+unix://${socket}`);
  const asked = new Map<number, PromiseWithResolvers<unknown>>();
  let sequence = 0;
  const opened = Promise.withResolvers<void>();
  ws.onopen = () => opened.resolve();
  ws.onerror = () => opened.reject(new Error(`cannot reach Codex's app server at ${socket}`));
  ws.onclose = () => {
    for (const answer of asked.values()) answer.reject(new Error("Codex's app server ended"));
    asked.clear();
  };
  ws.onmessage = (event) => {
    const said = JSON.parse(String(event.data));
    if (said.method) {
      // One with an ID is a question to whoever subscribed: never to us.
      if (said.id === undefined) hear(said.method, said.params);
      return;
    }
    const answer = asked.get(said.id);
    asked.delete(said.id);
    if (said.error) answer?.reject(new Error(said.error.message));
    else answer?.resolve(said.result);
  };
  await opened.promise;
  const client: Client = {
    call(method, params) {
      const id = ++sequence;
      const answer = Promise.withResolvers<unknown>();
      asked.set(id, answer);
      ws.send(JSON.stringify({ id, method, params }));
      return answer.promise as Promise<Calls[typeof method]>;
    },
    close: () => ws.close(),
  };
  await client.call('initialize', { clientInfo: { name: NAME, title: NAME, version: '1' }, capabilities: { experimentalApi: true } });
  ws.send(JSON.stringify({ method: 'initialized' }));
  return client;
}

/** What the inbox beside one Codex needs from around it; tests give their own. */
export interface CodexSurroundings {
  client: Client;
  /** The app server's process, which runs the agent's commands. */
  pid: number;
  /** The text in Codex's input box now. */
  look: () => Promise<string>;
  /** Tells the person something, once it can be shown without writing over Codex's screen. */
  tell: (text: string) => void;
  /** createBridge, but in tests. */
  bridge?: typeof createBridge;
}

/** The inbox beside a Codex. */
export interface Beside {
  /** Takes a notification of the app server. */
  heard(method: string, params: Heard): void;
  /** Everything heard so far is told. */
  settled(): Promise<void>;
  stop(): Promise<void> | undefined;
}

export function besideCodex(around: CodexSurroundings): Beside {
  const { client, look, tell } = around;
  let bridge: Bridge | undefined;
  let thread: Thread | undefined;
  let running = false;
  let sent = 0;
  let instructions = '';
  let compacting: PromiseWithResolvers<void> | undefined;
  /** What happened is told in order, though each step asks the server first. */
  let chain = Promise.resolve();

  const input = (text: string) => ({ threadId: thread!.id, clientUserMessageId: `${NAME}-${++sent}`, input: [{ type: 'text', text, text_elements: [] }] });
  const lastTurn = async (): Promise<Turn | undefined> => (await client.call('thread/turns/list', { threadId: thread!.id, limit: 1 })).data[0];
  const failed = (error: Error) => tell(error.message);

  /** Adds a message to the conversation, which starts no turn. */
  async function addItem(role: 'developer' | 'user', text: string) {
    await client.call('thread/inject_items', { threadId: thread!.id, items: [{ type: 'message', role, content: [{ type: 'input_text', text }] }] });
  }

  async function inject() {
    if (thread && instructions) await addItem('developer', instructions);
  }

  const remote: Remote = {
    async submit(text, how) {
      if (how === 'notice') return addItem('user', text);
      const turn = how === 'aside' ? await lastTurn() : undefined;
      if (turn?.status === 'inProgress') await client.call('turn/steer', { ...input(text), expectedTurnId: turn.id });
      else await client.call('turn/start', input(text));
    },
    async abort() {
      const turn = await lastTurn();
      if (turn?.status === 'inProgress') await client.call('turn/interrupt', { threadId: thread!.id, turnId: turn.id });
    },
    // Codex takes no instructions for a compaction: a plugin's go in what it sends before and after.
    async compact() {
      const mine = Promise.withResolvers<void>();
      // It may fail before the call below is answered: awaited only after.
      mine.promise.catch(() => {});
      compacting = mine;
      try {
        await client.call('thread/compact/start', { threadId: thread!.id });
        await mine.promise;
      } finally {
        if (compacting === mine) compacting = undefined;
      }
    },
    instruct(text) {
      instructions = text;
      void inject().catch(failed);
    },
    // Codex's terminal shows nothing of another client's.
    status: () => {},
    line: () => {},
    notify: tell,
    look,
  };

  async function open(next: Thread) {
    thread = next;
    running = false;
    if (bridge) {
      await bridge.opened(next.path!);
      await inject();
      return;
    }
    const create = around.bridge ?? createBridge;
    bridge = create({ harness: 'codex', remote, pid: around.pid, conversation: next.path!, folder: next.cwd, inPane: () => inHerdrPane() });
    await bridge.start();
  }

  async function changed(id: string, active: boolean) {
    if (id !== thread?.id) {
      const { thread: other } = await client.call('thread/read', { threadId: id });
      // A subagent's, or one Codex runs for itself (naming a conversation).
      if (other.ephemeral || other.parentThreadId || !other.path) return;
      await open(other);
    }
    if (active === running) return;
    running = active;
    const turn = await lastTurn();
    if (active) {
      const prompt = turn?.items.find((item) => item.type === 'userMessage');
      if (prompt && !prompt.clientId?.startsWith(`${NAME}-`)) await bridge!.typed(prompt.content?.map((part) => part.text ?? '').join('') ?? '');
      await bridge!.turnStarted();
      return;
    }
    const { data } = await client.call('thread/items/list', { threadId: id, limit: 50, sortDirection: 'desc' });
    const compacted = data.some(({ turnId, item }) => turnId === turn?.id && item.type === 'contextCompaction');
    if (compacted) {
      await bridge!.compacted(undefined);
      await inject();
    }
    // The one that ran in this turn: a plugin may ask for one as it hears that the turn ended.
    const ran = compacting;
    await bridge!.turnEnded(turn?.status === 'interrupted');
    if (compacted) ran?.resolve();
    else ran?.reject(new Error('Codex did not compact the conversation'));
  }

  return {
    heard(method, params) {
      if (method === 'thread/started' && params.thread) {
        const started = params.thread;
        if (!started.ephemeral && !started.parentThreadId && started.path) chain = chain.then(() => open(started)).catch(failed);
      } else if (method === 'thread/status/changed' && params.threadId && (params.status?.type === 'active' || params.status?.type === 'idle')) {
        const { threadId } = params;
        const active = params.status.type === 'active';
        chain = chain.then(() => changed(threadId, active)).catch(failed);
      }
    },
    settled: () => chain,
    stop: () => bridge?.stop(),
  };
}

/** Resolves to the exit code of a process that has the terminal. */
function exit(child: ChildProcess): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  child.on('error', reject);
  child.on('close', (code) => resolve(code ?? 1));
  return promise;
}

/** The options in `args` for the app server too. */
export function serverArgs(args: string[]): string[] {
  const chosen: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (SERVER_OPTIONS.includes(arg)) chosen.push(arg, args[++index] ?? '');
    else if (SERVER_OPTIONS.includes(arg.split('=')[0]!)) chosen.push(arg);
  }
  return chosen;
}

/** Runs `codex <args>` with the inbox, where it opens a conversation in a herdr pane; else as it is. */
export async function launch(args: string[]): Promise<number> {
  const { HERDR_PANE_ID: pane, HERDR_SOCKET_PATH: herdr } = process.env;
  // Ctrl+C is Codex's to take.
  process.on('SIGINT', () => {});
  if (!pane || !herdr || PLAIN.includes(args[0]!) || !inHerdrPane()) return exit(spawn('codex', args, { stdio: 'inherit' }));

  const folder = join(stateDir(), 'codex');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const socket = join(folder, `${process.pid}.sock`);
  const server = spawn('codex', ['app-server', '--listen', `unix://${socket}`, ...serverArgs(args)], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, [LAUNCHED]: '1' },
  });
  let errors = '';
  let pid = server.pid!;
  server.stderr.setEncoding('utf8').on('data', (text: string) => (errors = (errors + text).slice(-2000)));
  try {
    for (const end = Date.now() + START_MS; !existsSync(socket); await Bun.sleep(50)) {
      if (server.exitCode !== null || Date.now() > end) throw new Error(`Codex's app server did not start: ${errors.trim() || 'no answer'}`);
    }
    pid = innermost('codex', pid);
    let beside: Beside | undefined;
    const client = await connect(socket, (method, params) => beside?.heard(method, params));
    const told: string[] = [];
    beside = besideCodex({ client, pid, look: async () => inputOf(await paneScreen(herdr, pane)), tell: (text) => told.push(text) });
    const code = await exit(spawn('codex', ['--remote', `unix://${socket}`, ...args], { stdio: 'inherit' }));
    await beside.stop();
    client.close();
    for (const text of new Set(told)) console.error(`${NAME}: ${text}`);
    return code;
  } finally {
    // Its launcher too, which does not always pass the signal on.
    for (const each of new Set([pid, server.pid!])) if (alive(each)) process.kill(each);
    rmSync(socket, { force: true });
  }
}
