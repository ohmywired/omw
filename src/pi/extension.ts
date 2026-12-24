/**
 * The inbox for Pi agents: omp's (../omp/extension.ts), over Pi's extension API. Pi runs on Node, so nothing this imports
 * may need Bun. Where the two APIs differ:
 *
 * - Messages go in as custom messages, which the model reads as user messages. Pi puts a queued user message back in the
 *   input box when the person presses Esc, where another agent's words would pass for his; a custom one it drops, and
 *   the inbox wakes the agent with it again.
 * - The inbox's lines are a section of the system prompt: Pi sends a section again only when it changes.
 * - A run has ended at `agent_settled`: after `agent_end`, Pi may still retry, compact or take in queued messages.
 * - /new, /resume, /fork and /reload load the extension again in the same process, which stays the same agent.
 */
import {
  createInbox,
  identifyAgent,
  membershipReader,
  rulesFolders,
  type InboxContext,
  type InboxPi,
  type Surroundings,
} from '../omp/extension.ts';
import { workspaceLabel } from '../lib/herdr.ts';
import { envVar, NAME, PRODUCT } from '../lib/name.ts';
import { loadPluginsFor, type Loaded } from '../lib/plugins.ts';
import { inHerdrPane } from '../lib/processes.ts';
import { readRegistry, registryPath, setConversation } from '../lib/registry.ts';
import { inboxRoot } from '../lib/spool.ts';

/** The part of Pi's ExtensionContext this uses. */
export interface PiContext extends Omit<InboxContext, 'compact'> {
  compact(options: { customInstructions?: string; onComplete?: (result: unknown) => void; onError?: (error: Error) => void }): void;
}

/** The part of Pi's ExtensionAPI this uses. */
export interface PiApi {
  on(event: string, handler: (event: unknown, ctx: PiContext) => unknown): void;
  /** Starts a turn on an idle agent; `steer` gives it to a working one at its next step. */
  sendMessage(
    message: { customType: string; content: string; display: boolean },
    options: { triggerTurn: boolean; deliverAs: 'steer' },
  ): void;
}

/** Pi's event for one of omp's, where the names differ. */
const EVENTS: Record<string, string> = { agent_end: 'agent_settled' };

function contextOf(ctx: PiContext): InboxContext {
  return {
    hasUI: ctx.hasUI,
    mode: ctx.mode,
    isIdle: () => ctx.isIdle(),
    abort: () => ctx.abort(),
    compact: (customInstructions) => {
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      ctx.compact({ customInstructions, onComplete: resolve, onError: reject });
      return promise;
    },
    sessionManager: ctx.sessionManager,
    ui: ctx.ui,
  };
}

/** Pi's API as the inbox and its plugins use omp's. */
export function asOmp(pi: PiApi): InboxPi {
  return {
    on(event, handler) {
      if (event !== 'before_agent_start') {
        pi.on(EVENTS[event] ?? event, (value, ctx) => handler(value, contextOf(ctx)));
        return;
      }
      pi.on(event, async (value, ctx) => {
        const { systemPromptOptions } = value as { systemPromptOptions: { sections: Record<string, string> } };
        const result = (await handler({ ...(value as object), systemPrompt: [] }, contextOf(ctx))) as { systemPrompt?: string[]; message?: object } | undefined;
        if (!result?.systemPrompt) return;
        const { sections } = systemPromptOptions;
        const lines = result.systemPrompt.join('\n');
        // The options are made anew each run: what is there came from a plugin of this run.
        sections[PRODUCT] = sections[PRODUCT] ? `${sections[PRODUCT]}\n${lines}` : lines;
        return result.message && { message: result.message };
      });
    },
    // Both cases at once: an agent that started or ended a turn meanwhile still gets it.
    sendUserMessage: (text, options) => pi.sendMessage({ customType: NAME, content: text, display: true }, { triggerTurn: !options?.notice, deliverAs: 'steer' }),
  };
}

/** The text of one of the inbox's messages as Pi adds it to the conversation (`message_start`). */
export function takenIn(event: unknown): string | undefined {
  const { message } = event as { message: { role: string; customType?: string; content: unknown } };
  return message.role === 'custom' && message.customType === NAME && typeof message.content === 'string' ? message.content : undefined;
}

/** Where the process keeps the ID of the agent it is, for the extension loaded again in it. */
const PROCESS_AGENT = Symbol.for(`${NAME}.agent`);

export default function extension(pi: PiApi): void {
  if (!process.env.HERDR_PANE_ID) return;
  const processState = globalThis as { [PROCESS_AGENT]?: string };
  const registry = registryPath();
  const folder = process.cwd();
  const plugins: Loaded[] = [];
  const around: Surroundings = {
    env: process.env,
    folder,
    root: inboxRoot(),
    registry,
    plugins,
    workspaceLabel,
    inPane: () => inHerdrPane(),
    harness: 'pi',
  };
  createInbox(asOmp(pi), {
    identify: async (ctx) => {
      plugins.push(...(await loadPluginsFor(folder)));
      const known = processState[PROCESS_AGENT];
      const agent = await identifyAgent(ctx, known ? { ...around, env: { ...process.env, [envVar('AGENT_ID')]: known } } : around);
      if (!agent) return null;
      processState[PROCESS_AGENT] = agent.id;
      await Promise.all(rulesFolders(readRegistry(registry), agent).map((other) => loadPluginsFor(other)));
      return agent;
    },
    membership: membershipReader(registry, plugins),
    plugins,
    record: (id, conversation) => setConversation(id, conversation),
    opening: true,
    takenIn,
  });
}
