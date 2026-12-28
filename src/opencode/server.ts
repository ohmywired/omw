import { join } from 'node:path';
import { NAME } from '../lib/name.ts';
import { stateDir } from '../lib/paths.ts';
import {
  CHANNEL,
  PLUGIN_ID,
  readSessionRecord,
  removeSessionRecord,
  writeSessionRecord,
  type RpcRequest,
  type RpcResponse,
  type SessionRecord,
} from './channel.ts';

/**
 * The OpenCode server side of the inbox. OpenCode runs one shared server across panes, with one plugin instance per
 * project folder. Each pane's TUI registers the session it has open on disk: this adds that agent's instructions to
 * every model request and compaction of that session, links child subagent sessions to their parent pane's agent for
 * `callerOf`, and submits synthetic messages, interrupts and compactions for the TUI.
 */

export interface StoredSession {
  id: string;
  parentID?: string;
  time?: { busy?: number; idle?: number };
}

export interface ServerContext {
  session: {
    get(input: { sessionID: string }): Promise<StoredSession | undefined>;
    synthetic(input: {
      sessionID: string;
      text: string;
      delivery?: 'steer' | 'queue';
      resume?: boolean;
      metadata?: Record<string, unknown>;
    }): Promise<unknown>;
    interrupt(input: { sessionID: string; resume?: boolean }): Promise<unknown>;
    compact(input: { sessionID: string }): Promise<unknown>;
    hook(
      name: 'context' | 'compaction',
      callback: (event: { sessionID: string; system: { type: 'text'; text: string }[] }) => void | Promise<void>,
    ): Promise<unknown>;
  };
  event?: {
    subscribe(input?: {
      types?: string[];
      signal?: AbortSignal;
    }): AsyncIterable<{ type?: string; data?: Record<string, unknown> }>;
  };
  rpc: {
    register(
      definition: typeof CHANNEL,
      handlers: { call(input: RpcRequest): Promise<RpcResponse> },
    ): Promise<unknown>;
  };
}

export interface ServerOptions {
  state?: string;
  root?: string;
  pid?: number;
}

/** Whether OpenCode reports a turn in progress on `info`. */
export function isWorking(info: StoredSession | undefined): boolean {
  const busy = info?.time?.busy;
  if (busy === undefined) return false;
  return (info?.time?.idle ?? 0) < busy;
}

export function createServer(options: ServerOptions = {}) {
  return {
    id: PLUGIN_ID,
    async setup(context: ServerContext) {
      const state = options.state ?? stateDir();
      const root = options.root ?? join(state, 'inbox');
      const serverPid = options.pid ?? process.pid;
      const compactionNotes = new Map<string, string>();

      /** Walks `parentID` so a subagent's bash command counts as its pane's parent session (docs/how-it-works.md). */
      async function linkChildSession(sessionID: string, parentID: string): Promise<SessionRecord | null> {
        let current: string | undefined = parentID;
        for (let depth = 0; current && depth < 8; depth++) {
          const parentRecord = readSessionRecord(current, state, root);
          if (parentRecord) {
            const linked: SessionRecord = { agentId: parentRecord.agentId, panePid: parentRecord.panePid, instructions: '' };
            writeSessionRecord(sessionID, linked, state);
            return linked;
          }
          const info: StoredSession | undefined = await context.session.get({ sessionID: current }).catch(() => undefined);
          current = info?.parentID && info.parentID !== current ? info.parentID : undefined;
        }
        return null;
      }

      /** Reads `sessionID`'s record from disk, linking a resumed or pre-reload child session on demand. */
      async function resolveRecord(sessionID: string): Promise<SessionRecord | null> {
        const record = readSessionRecord(sessionID, state, root);
        if (record) return record;
        const info = await context.session.get({ sessionID }).catch(() => undefined);
        if (info?.parentID) return linkChildSession(sessionID, info.parentID);
        return null;
      }

      await context.session.hook('context', async (event) => {
        const record = await resolveRecord(event.sessionID);
        if (record?.instructions) event.system.push({ type: 'text', text: record.instructions });
      });

      await context.session.hook('compaction', async (event) => {
        const record = await resolveRecord(event.sessionID);
        if (record?.instructions) event.system.push({ type: 'text', text: record.instructions });
        const note = compactionNotes.get(event.sessionID);
        if (note) {
          compactionNotes.delete(event.sessionID);
          event.system.push({ type: 'text', text: note });
        }
      });

      const controller = new AbortController();
      if (context.event) {
        void (async () => {
          try {
            for await (const event of context.event!.subscribe({ types: ['session.created'], signal: controller.signal })) {
              if (event?.type !== 'session.created') continue;
              const sessionID = event.data?.sessionID;
              const parentID = event.data?.parentID;
              if (typeof sessionID === 'string' && typeof parentID === 'string') await linkChildSession(sessionID, parentID);
            }
          } catch {
            // Stream closed on reload or shutdown.
          }
        })();
      }

      await context.rpc.register(CHANNEL, {
        async call(input: RpcRequest): Promise<RpcResponse> {
          if (input.action === 'open') {
            const info = await context.session.get({ sessionID: input.sessionID }).catch(() => undefined);
            return { serverPid, working: isWorking(info) };
          }
          if (input.action === 'instruct') {
            const record: SessionRecord = { agentId: input.agentId, panePid: input.panePid, instructions: input.instructions };
            writeSessionRecord(input.sessionID, record, state);
            return { ok: true };
          }
          if (input.action === 'close') {
            compactionNotes.delete(input.sessionID);
            removeSessionRecord(input.sessionID, input.panePid, state);
            return { ok: true };
          }
          if (input.action === 'submit') {
            const delivery = input.how === 'aside' ? 'steer' : 'queue';
            await context.session.synthetic({
              sessionID: input.sessionID,
              text: input.text,
              delivery,
              resume: input.how !== 'notice',
              metadata: { [NAME]: true },
            });
            return { ok: true };
          }
          if (input.action === 'abort') {
            await context.session.interrupt({ sessionID: input.sessionID, resume: false });
            return { ok: true };
          }
          if (input.action === 'compact') {
            const note = input.instructions?.trim();
            if (note) compactionNotes.set(input.sessionID, note);
            try {
              await context.session.compact({ sessionID: input.sessionID });
            } catch (error) {
              compactionNotes.delete(input.sessionID);
              throw error;
            }
            return { ok: true };
          }
          throw new Error(`Unknown ${PLUGIN_ID} RPC action.`);
        },
      });

      return () => controller.abort();
    },
  };
}

export default createServer();
