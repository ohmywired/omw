import { createBridge, type Bridge, type Remote } from '../lib/bridge.ts';
import { agentInPane } from '../lib/caller.ts';
import { paneScreen } from '../lib/herdr.ts';
import { NAME } from '../lib/name.ts';
import { stateDir } from '../lib/paths.ts';
import { inHerdrPane } from '../lib/processes.ts';
import { readRegistry, registryPath } from '../lib/registry.ts';
import { inboxRoot } from '../lib/spool.ts';
import type { Surroundings } from '../omp/extension.ts';
import {
  CHANNEL,
  conversationPath,
  PLUGIN_ID,
  removeSessionRecord,
  screenInputOf,
  seedSay,
  writeSay,
  writeSessionRecord,
  type RpcRequest,
  type RpcResponse,
} from './channel.ts';

/**
 * The OpenCode TUI side of the inbox. Runs inside each pane's TUI process, so `process.pid` and `HERDR_*` are that
 * pane's own. Reads and sets the prompt's textarea directly when it is the sole editor on the session route (falling
 * back to the pane's screen when not), shows the agent's handle and mail in the footer and any waiting-message notice
 * above the composer, and drives the conversation through the server plugin's RPC channel.
 */

const POLL_MS = 250;

export interface EditorNode {
  plainText: string;
  setText(text: string): void;
  cursorOffset?: number;
  isDestroyed?: boolean;
}

export interface SlotHandle {
  view: unknown;
  isDestroyed(): boolean;
  destroy(): void;
  set(text: string | undefined, color?: unknown): void;
}

export type SlotWrap = 'none' | 'word';
export type SlotFactory = (renderer: unknown, id: string, wrap: SlotWrap) => SlotHandle;

export interface OpentuiChunk {
  __isChunk: true;
  text: string;
  fg?: unknown;
}

export interface OpentuiNode {
  content: unknown;
  isDestroyed?: boolean;
  destroy(): void;
}

export interface OpentuiRuntime {
  StyledText: new (chunks: OpentuiChunk[]) => unknown;
  TextRenderable: new (renderer: never, options: { id: string; content: string; wrapMode: SlotWrap }) => OpentuiNode;
  createSignal<Value>(initial: Value): [() => Value, (next: Value) => unknown];
}

/** Builds a reactive OpenTUI slot node from the host's runtime exports, keeping all slot logic in typed code. */
export function createOpentuiSlot(runtime: OpentuiRuntime): SlotFactory {
  return (renderer, id, wrap) => {
    const [shown, setShown] = runtime.createSignal(false);
    const node = new runtime.TextRenderable(renderer as never, { id, content: '', wrapMode: wrap });
    return {
      view: () => (shown() ? node : null),
      isDestroyed: () => Boolean(node.isDestroyed),
      destroy: () => node.destroy(),
      set(text, color) {
        const chunk: OpentuiChunk = text ? { __isChunk: true, text } : { __isChunk: true, text: '' };
        if (text && color !== undefined) chunk.fg = color;
        node.content = new runtime.StyledText([chunk]);
        setShown(Boolean(text));
      },
    };
  };
}

/** Builds the OpenCode TUI plugin from the host's `@opentui/core` and `solid-js` exports. */
export function createOpencodeTui(runtime: OpentuiRuntime, options: TuiOptions = {}) {
  return createTui(createOpentuiSlot(runtime), options);
}

interface StoredMessage {
  type?: string;
  content?: { type?: string; text?: string }[];
}

interface CompactionWaiter {
  resolve(): void;
  reject(error: Error): void;
}

export interface TuiContext {
  location?: { directory?: string };
  renderer?: {
    root?: unknown;
    currentFocusedRenderable?: unknown;
  };
  theme?: {
    text?: {
      muted?: unknown;
      feedback?: { warning?: { base?: unknown } };
    };
  };
  client: {
    rpc(definition: typeof CHANNEL): { call(input: RpcRequest): Promise<RpcResponse> };
  };
  data: {
    on(type: string, handler: (event: unknown) => void): () => void;
    session?: {
      status?: (sessionID: string) => { type?: string } | undefined;
      message?: {
        list?: (sessionID: string) => ReadonlyArray<unknown>;
        sync?: (sessionID: string) => Promise<unknown>;
      };
    };
  };
  ui: {
    router: { current(): { type: string; sessionID?: string } };
    slot(entry: { append: string; render: (input: { sessionID?: string }) => unknown }): () => void;
    toast?: { show(input: { variant?: 'info' | 'warning' | 'error'; title?: string; message: string }): void };
  };
}

export interface TuiOptions {
  env?: NodeJS.ProcessEnv;
  folder?: string;
  pid?: number;
  state?: string;
  inPane?: () => boolean;
  timers?: boolean;
  lookScreen?: (socket: string, pane: string) => Promise<string>;
  surroundings?: Partial<Surroundings>;
}

function isEditor(node: unknown): node is EditorNode {
  return Boolean(
    node &&
      typeof node === 'object' &&
      !(node as { isDestroyed?: boolean }).isDestroyed &&
      typeof (node as EditorNode).plainText === 'string' &&
      typeof (node as EditorNode).setText === 'function',
  );
}

function childrenOf(node: unknown): unknown[] {
  if (!node || typeof node !== 'object') return [];
  const typed = node as { getChildren?: () => unknown[]; children?: unknown[] };
  if (typeof typed.getChildren === 'function') return typed.getChildren();
  return Array.isArray(typed.children) ? typed.children : [];
}

/**
 * Finds live textarea renderables in `root` in depth-first document order, stopping after two. On the session route,
 * one textarea is the session composer; more than one means a dialog or prompt input is open on top of it.
 */
export function findEditorsIn(root: unknown): EditorNode[] {
  if (!root) return [];
  const found: EditorNode[] = [];
  const stack: unknown[] = [root];
  while (stack.length && found.length < 2) {
    const current = stack.pop();
    if (isEditor(current)) found.push(current);
    const kids = childrenOf(current);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return found;
}

/** The sole live textarea in `root`, or `null` when none is mounted or another input dialog is open beside it. */
export function findEditorIn(root: unknown): EditorNode | null {
  const editors = findEditorsIn(root);
  return editors.length === 1 ? editors[0]! : null;
}

/** The newest assistant text already in `messages`, for seeding `LAST SAID` when attaching to an open session. */
export function newestAssistantText(messages: ReadonlyArray<unknown>): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as StoredMessage | undefined;
    if (message?.type !== 'assistant' || !Array.isArray(message.content)) continue;
    const text = message.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text!)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return null;
}

/** Pre-compaction context tokens from OpenCode's `TokenUsage.Info` (`input` plus cached input tokens). */
function compactionTokensOf(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const tokens = raw as { input?: unknown; cache?: { read?: unknown; write?: unknown } };
  const input = typeof tokens.input === 'number' ? tokens.input : undefined;
  const read = typeof tokens.cache?.read === 'number' ? tokens.cache.read : 0;
  const write = typeof tokens.cache?.write === 'number' ? tokens.cache.write : 0;
  if (input === undefined && read === 0 && write === 0) return undefined;
  return (input ?? 0) + read + write;
}

function eventData(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as { data?: unknown; properties?: unknown };
  if (record.data && typeof record.data === 'object') return record.data as Record<string, unknown>;
  if (record.properties && typeof record.properties === 'object') return record.properties as Record<string, unknown>;
  return record as Record<string, unknown>;
}

export function createTui(makeSlot: SlotFactory, options: TuiOptions = {}) {
  return {
    id: PLUGIN_ID,
    async setup(context: TuiContext) {
      const env = options.env ?? process.env;
      const pane = env.HERDR_PANE_ID;
      const socket = env.HERDR_SOCKET_PATH;
      const pid = options.pid ?? process.pid;
      const inPane = options.inPane ?? (() => inHerdrPane(pid));
      if (!pane || !socket || !inPane()) return;
      const activePane: string = pane;
      const activeSocket: string = socket;

      const state = options.state ?? stateDir();
      const root = options.surroundings?.root ?? inboxRoot();
      const registry = options.surroundings?.registry ?? registryPath();
      const folder = options.folder ?? context.location?.directory ?? process.cwd();
      const lookScreen = options.lookScreen ?? paneScreen;
      const rpc = context.client.rpc(CHANNEL);

      let bridge: Bridge | undefined;
      let active = false;
      let ended = false;
      let reported = false;
      let currentSession: string | undefined;
      let currentRunner: number | undefined;
      let agentId: string | undefined;
      let instructions = '';
      let statusText: string | undefined;
      let lineText: string | undefined;
      let turnText = '';
      let attachingTurn: 'working' | 'idle' | undefined;
      let chain = Promise.resolve();

      const footers = new Map<string, SlotHandle>();
      const banners = new Map<string, SlotHandle>();
      const compacting = new Map<string, CompactionWaiter>();

      const mutedColor = () => context.theme?.text?.muted;
      const warningColor = () => context.theme?.text?.feedback?.warning?.base ?? context.theme?.text?.muted;

      function failOnce(error: unknown) {
        if (reported || ended) return;
        reported = true;
        const detail = error instanceof Error ? error.message : String(error);
        context.ui.toast?.show({ variant: 'error', title: NAME, message: detail });
      }

      function settleCompaction(sessionID: string, error?: Error) {
        const waiter = compacting.get(sessionID);
        if (!waiter) return;
        compacting.delete(sessionID);
        if (error) waiter.reject(error);
        else waiter.resolve();
      }

      function refreshSlots() {
        for (const [sessionID, handle] of footers) {
          if (handle.isDestroyed()) footers.delete(sessionID);
          else handle.set(sessionID === currentSession ? statusText : undefined, mutedColor());
        }
        for (const [sessionID, handle] of banners) {
          if (handle.isDestroyed()) banners.delete(sessionID);
          else handle.set(sessionID === currentSession ? lineText : undefined, warningColor());
        }
      }

      function slotFor(
        map: Map<string, SlotHandle>,
        prefix: string,
        wrap: SlotWrap,
        sessionID: string | undefined,
        text: () => string | undefined,
        color: () => unknown,
      ): unknown {
        const key = sessionID ?? '';
        let handle = map.get(key);
        if (!handle || handle.isDestroyed()) {
          handle = makeSlot(context.renderer, `${PLUGIN_ID}-${prefix}-${key || 'current'}`, wrap);
          map.set(key, handle);
        }
        handle.set(sessionID && sessionID === currentSession ? text() : undefined, color());
        return handle.view;
      }

      function onSessionView(): boolean {
        const route = context.ui.router.current();
        return route.type === 'session' && (!route.sessionID || !currentSession || route.sessionID === currentSession);
      }

      function findComposer(): EditorNode | null {
        if (!onSessionView()) return null;
        const editors = findEditorsIn(context.renderer?.root);
        if (editors.length > 1) return null;
        if (editors.length === 1) return editors[0]!;
        if (isEditor(context.renderer?.currentFocusedRenderable)) return context.renderer!.currentFocusedRenderable;
        return null;
      }

      function publishInstructions() {
        if (!currentSession || !agentId || !instructions) return;
        const sessionID = currentSession;
        writeSessionRecord(sessionID, { agentId, panePid: pid, instructions }, state);
        void rpc.call({ action: 'instruct', sessionID, agentId, panePid: pid, instructions }).catch(failOnce);
      }

      const remote: Remote = {
        async submit(text, how) {
          if (!currentSession) throw new Error('no OpenCode session is open');
          await rpc.call({ action: 'submit', sessionID: currentSession, text, how });
        },
        async abort() {
          if (currentSession) await rpc.call({ action: 'abort', sessionID: currentSession });
        },
        async compact(note) {
          const sessionID = currentSession;
          if (!sessionID) throw new Error('no OpenCode session is open');
          settleCompaction(sessionID, new Error('compaction superseded'));
          const done = new Promise<void>((resolve, reject) => {
            compacting.set(sessionID, { resolve, reject });
          });
          try {
            await rpc.call({ action: 'compact', sessionID, ...(note ? { instructions: note } : {}) });
          } catch (error) {
            compacting.delete(sessionID);
            throw error;
          }
          await done;
        },
        fill(text) {
          const target = findComposer();
          if (!target) return;
          target.setText(text);
          if (typeof target.cursorOffset === 'number') target.cursorOffset = text.length;
        },
        async look() {
          if (!onSessionView()) return undefined;
          const editors = findEditorsIn(context.renderer?.root);
          if (editors.length > 1) return undefined;
          if (editors.length === 1) return editors[0]!.plainText;
          if (isEditor(context.renderer?.currentFocusedRenderable)) return context.renderer!.currentFocusedRenderable.plainText;
          return screenInputOf(await lookScreen(activeSocket, activePane));
        },
        status(text) {
          statusText = text;
          refreshSlots();
        },
        line(text) {
          lineText = text;
          refreshSlots();
        },
        notify(text) {
          context.ui.toast?.show({ variant: 'info', title: NAME, message: text });
        },
        instruct(text) {
          instructions = text;
          publishInstructions();
        },
      };

      async function seedSessionSay(sessionID: string, file: string) {
        let messages = context.data.session?.message?.list?.(sessionID) ?? [];
        if (!messages.length && context.data.session?.message?.sync) {
          await context.data.session.message.sync(sessionID).catch(() => undefined);
          messages = context.data.session?.message?.list?.(sessionID) ?? [];
        }
        seedSay(file, newestAssistantText(messages));
      }

      async function attachSession(sessionID: string) {
        if (ended || sessionID === currentSession) return;
        const previous = currentSession;
        if (previous) {
          settleCompaction(previous, new Error('session switched before compaction finished'));
          removeSessionRecord(previous, pid, state);
          void rpc.call({ action: 'close', sessionID: previous, panePid: pid }).catch(() => undefined);
        }
        currentSession = sessionID;
        turnText = '';
        attachingTurn = undefined;
        const file = conversationPath(sessionID, state);
        await seedSessionSay(sessionID, file);
        const opened = (await rpc.call({ action: 'open', sessionID })) as { serverPid: number; working: boolean };
        if (ended || currentSession !== sessionID) return;

        if (bridge && currentRunner !== opened.serverPid) {
          await bridge.stop();
          bridge = undefined;
          active = false;
        }

        if (!bridge) {
          currentRunner = opened.serverPid;
          bridge = createBridge({
            harness: 'opencode',
            remote,
            pid,
            runner: opened.serverPid,
            conversation: file,
            folder,
            inPane,
            timers: options.timers,
            surroundings: { env, root, registry, ...options.surroundings },
          });
          const initialEditor = findComposer();
          if (initialEditor) bridge.edited(initialEditor.plainText);
          active = await bridge.start();
          agentId = active ? agentInPane(readRegistry(registry), activePane, activeSocket, root)?.id : undefined;
          if (!active || !agentId) {
            await bridge.stop();
            bridge = undefined;
            active = false;
            return;
          }
        } else {
          const currentEditor = findComposer();
          if (currentEditor) bridge.edited(currentEditor.plainText);
          await bridge.opened(file);
        }

        publishInstructions();
        const localStatus = context.data.session?.status?.(sessionID)?.type;
        const working =
          attachingTurn === 'working' ||
          (attachingTurn !== 'idle' && (opened.working || localStatus === 'busy' || localStatus === 'retry'));
        attachingTurn = undefined;
        if (working) await bridge.turnStarted();
        refreshSlots();
      }

      function enqueue(step: () => Promise<void>) {
        chain = chain.then(step).catch(failOnce);
        return chain;
      }

      function checkRouteAndDraft() {
        if (ended) return;
        const route = context.ui.router.current();
        if (route.type === 'session' && route.sessionID && route.sessionID !== currentSession) {
          void enqueue(() => attachSession(route.sessionID!));
        }
        if (!bridge || !active) return;
        if (!onSessionView() || findEditorsIn(context.renderer?.root).length > 1) {
          bridge.edited(undefined);
          return;
        }
        const target = findComposer();
        if (target) bridge.edited(target.plainText);
      }

      const offFooter = context.ui.slot({
        append: 'prompt.footer.status',
        render: (input) => slotFor(footers, 'status', 'none', input.sessionID, () => statusText, mutedColor),
      });
      const offBanner = context.ui.slot({
        append: 'session.composer.top',
        render: (input) => slotFor(banners, 'line', 'word', input.sessionID, () => lineText, warningColor),
      });

      const unsubscribers = [
        offFooter,
        offBanner,
        context.data.on('tui.session.select', (raw) => {
          const sessionID = eventData(raw).sessionID;
          if (typeof sessionID === 'string') void enqueue(() => attachSession(sessionID));
        }),
        context.data.on('session.inbox.enqueued', (raw) => {
          const data = eventData(raw);
          const sessionID = currentSession;
          if (!sessionID || data.sessionID !== sessionID || !bridge || !active) return;
          const item = data.item as { type?: string; payload?: { text?: string; metadata?: Record<string, unknown> } } | undefined;
          if (item?.type !== 'user' || item.payload?.metadata?.[NAME]) return;
          const text = typeof item.payload?.text === 'string' ? item.payload.text : '';
          const target = findComposer();
          if (target) bridge.edited(target.plainText);
          void enqueue(() => bridge!.typed(text));
        }),
        context.data.on('session.execution.started', (raw) => {
          if (eventData(raw).sessionID !== currentSession) return;
          turnText = '';
          if (!bridge || !active) attachingTurn = 'working';
          else void enqueue(() => bridge!.turnStarted());
        }),
        context.data.on('session.execution.succeeded', (raw) => {
          if (eventData(raw).sessionID !== currentSession) return;
          if (!bridge || !active) attachingTurn = 'idle';
          else void enqueue(() => bridge!.turnEnded(false));
        }),
        context.data.on('session.execution.failed', (raw) => {
          const sessionID = eventData(raw).sessionID;
          if (typeof sessionID !== 'string' || sessionID !== currentSession) return;
          settleCompaction(sessionID, new Error('session execution failed during compaction'));
          if (!bridge || !active) attachingTurn = 'idle';
          else void enqueue(() => bridge!.turnEnded(false));
        }),
        context.data.on('session.execution.interrupted', (raw) => {
          const data = eventData(raw);
          const sessionID = data.sessionID;
          if (typeof sessionID !== 'string' || sessionID !== currentSession) return;
          settleCompaction(sessionID, new Error('compaction interrupted'));
          if (!bridge || !active) attachingTurn = 'idle';
          else void enqueue(() => bridge!.turnEnded(data.reason === 'user'));
        }),
        context.data.on('session.text.ended', (raw) => {
          const data = eventData(raw);
          const sessionID = currentSession;
          if (!sessionID || data.sessionID !== sessionID || typeof data.text !== 'string') return;
          const piece = data.text.trim();
          if (!piece) return;
          turnText = turnText ? `${turnText}\n${piece}` : piece;
          writeSay(conversationPath(sessionID, state), turnText);
        }),
        context.data.on('session.compaction.ended', (raw) => {
          const data = eventData(raw);
          const sessionID = currentSession;
          if (!sessionID || data.sessionID !== sessionID) return;
          const tokens = compactionTokensOf(data.tokens);
          void enqueue(async () => {
            if (bridge && active) await bridge.compacted(tokens);
            settleCompaction(sessionID);
          });
        }),
        context.data.on('session.compaction.failed', (raw) => {
          const data = eventData(raw);
          if (typeof data.sessionID !== 'string') return;
          const detail = (data.error as { message?: string } | undefined)?.message ?? 'OpenCode compaction failed';
          settleCompaction(data.sessionID, new Error(detail));
        }),
      ];

      const initial = context.ui.router.current();
      if (initial.type === 'session' && initial.sessionID) {
        await enqueue(() => attachSession(initial.sessionID!));
      }

      let poll: ReturnType<typeof setInterval> | undefined;
      if (options.timers !== false) {
        poll = setInterval(checkRouteAndDraft, POLL_MS);
        poll.unref?.();
      }
      checkRouteAndDraft();

      const cleanup = () => {
        if (ended) return;
        ended = true;
        clearInterval(poll);
        for (const off of unsubscribers) off();
        for (const sessionID of [...compacting.keys()]) settleCompaction(sessionID, new Error('plugin unloaded'));
        for (const handle of [...footers.values(), ...banners.values()]) if (!handle.isDestroyed()) handle.destroy();
        footers.clear();
        banners.clear();
        if (currentSession) {
          removeSessionRecord(currentSession, pid, state);
          void rpc.call({ action: 'close', sessionID: currentSession, panePid: pid }).catch(() => undefined);
        }
        void bridge?.stop();
      };
      process.once('exit', cleanup);

      return Object.assign(cleanup, {
        settled: () => chain,
        check: checkRouteAndDraft,
      });
    },
  };
}
