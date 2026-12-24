import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { NAME, PRODUCT } from '../lib/name.ts';
import { claimAgent, type AgentEntry, type Start } from '../lib/registry.ts';
import { delivered, presenceOf, queued, queueMessage, type Sender } from '../lib/spool.ts';
import { createInbox, type Membership } from '../omp/extension.ts';
import { asOmp, takenIn, type PiApi, type PiContext } from '../pi/extension.ts';
import { scratchDir } from './scratch.ts';

let root: string;
beforeEach(() => (root = scratchDir('pi')));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ME = 'omw_ada';
const ADA: AgentEntry = {
  id: ME, handle: 'AgentAda', role: null, groups: [], folder: '/home/u/Games', harness: 'pi', created: '', pane: 'w1:p1', session: 'test',
};
const MEMBERSHIP: Membership = { entry: ADA, groups: ['personal'], fenced: undefined, lines: [], status: 'AgentAda' };
const GEORGE: Sender = { kind: 'agent', from: 'AgentGeorge', fromId: 'omw_george', fromGroup: 'personal' };

/** A fake Pi running the inbox as Ada: what it was sent, and its events. */
async function start() {
  const handlers = new Map<string, ((event: unknown, ctx: PiContext) => unknown)[]>();
  const sent: { text: string; options: { triggerTurn: boolean; deliverAs: string } }[] = [];
  const state = { idle: true, compact: 'done' as 'done' | 'failed' };
  const ctx: PiContext = {
    hasUI: true,
    mode: 'tui',
    isIdle: () => state.idle,
    abort: () => {},
    compact: ({ onComplete, onError }) => (state.compact === 'done' ? onComplete?.('compacted') : onError?.(new Error('no model'))),
    ui: { getEditorText: () => '', setEditorText: () => {}, setWidget: () => {}, setStatus: () => {}, notify: () => {} },
  };
  const pi: PiApi = {
    on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    sendMessage: ({ content }, options) => void sent.push({ text: content, options }),
  };
  /** What the last handler of an event answers. */
  const emit = async (event: string, value: unknown = {}) => {
    let answer: unknown;
    for (const handler of handlers.get(event) ?? []) answer = await handler(value, ctx);
    return answer;
  };
  const omp = asOmp(pi);
  const inbox = createInbox(omp, { identify: async () => ADA, membership: () => MEMBERSHIP, root, timers: false, pane: 'w1:p1', socket: null, opening: true, takenIn });
  await emit('session_start');
  await inbox.started;
  return { inbox, omp, sent, state, emit };
}

test('a message starts a turn on an idle Pi and reaches a working one at its next step, never as a queued user message', async () => {
  const { inbox, sent, state, emit } = await start();
  queueMessage(ME, GEORGE, 'the map is done', root);
  inbox.tick(true);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain('the map is done');
  expect(sent[0]!.options).toEqual({ triggerTurn: true, deliverAs: 'steer' });

  state.idle = false;
  await emit('agent_start');
  queueMessage(ME, GEORGE, 'one more', root);
  inbox.tick(true);
  expect(sent).toHaveLength(2);
  expect(delivered(ME, root).map((message) => message.delivered?.how)).toEqual(['woke', 'aside']);
});

test('of two messages queued in a run, the one Pi took in stays read, and the one Esc dropped wakes the agent again', async () => {
  const { inbox, sent, state, emit } = await start();
  state.idle = false;
  await emit('agent_start');
  queueMessage(ME, GEORGE, 'taken', root);
  queueMessage(ME, GEORGE, 'dropped', root);
  inbox.tick(true);
  await emit('message_start', { message: { role: 'custom', customType: NAME, content: sent[0]!.text } });
  // Esc: Pi empties its queue, and starts one more step, aborted.
  await emit('turn_start');
  await emit('message_end', { message: { role: 'assistant', stopReason: 'aborted' } });
  state.idle = true;
  await emit('agent_settled');
  try {
    setSystemTime(Date.now() + 61_000);
    inbox.tick();
  } finally {
    setSystemTime();
  }
  expect(sent).toHaveLength(3);
  expect(sent[2]!.text).toBe(sent[1]!.text);
});

test('a notice starts no turn on a Pi: it goes with the first request of the next one, or while tools run; dropped by Esc, it waits', async () => {
  const { inbox, sent, state, emit } = await start();
  const notice = (text: string) => queueMessage(ME, GEORGE, text, root, undefined, undefined, true);
  notice('the stack moved');
  inbox.tick(true);
  expect(sent).toEqual([]);
  const answer = (await emit('before_agent_start', { systemPromptOptions: { sections: {} } })) as { message: { customType: string; content: string } };
  expect(answer.message.customType).toBe(NAME);
  expect(answer.message.content).toContain('\nthe stack moved\n');
  await emit('message_start', { message: { role: 'custom', ...answer.message } });
  expect(queued(ME, root)).toEqual([]);
  state.idle = false;
  await emit('agent_start');
  await emit('turn_start');
  notice('and back');
  await emit('tool_execution_start');
  inbox.tick(true);
  expect(sent.map(({ options }) => options)).toEqual([{ triggerTurn: false, deliverAs: 'steer' }]);
  // Pi never took it in.
  state.idle = true;
  await emit('agent_settled');
  expect(queued(ME, root)).toHaveLength(1);
  expect(sent).toHaveLength(1);
});

test('a Pi between agent_end and agent_settled is still working: its run may go on', async () => {
  const { state, emit } = await start();
  state.idle = false;
  await emit('agent_start');
  await emit('agent_end');
  expect(presenceOf(ME, root)?.state).toBe('working');
  state.idle = true;
  await emit('agent_settled');
  expect(presenceOf(ME, root)?.state).toBe('idle');
  expect(queued(ME, root)).toEqual([]);
});

test("the inbox's lines are a section of Pi's system prompt, a plugin's after them", async () => {
  const { inbox, omp, emit } = await start();
  omp.on('before_agent_start', () => ({ systemPrompt: ['a line from a plugin'] }));
  const sections: Record<string, string> = {};
  await emit('before_agent_start', { systemPromptOptions: { sections } });
  expect(Object.keys(sections)).toEqual([PRODUCT]);
  expect(sections[PRODUCT]).toContain(inbox.mark);
  expect(sections[PRODUCT]).toContain('You are AgentAda');
  expect(sections[PRODUCT]).toEndWith('\na line from a plugin');
});

test('a plugin awaits a compaction, and hears of one that failed', async () => {
  const { omp, state, emit } = await start();
  let result: Promise<unknown> | undefined;
  omp.on('probe', (_event, ctx) => void (result = ctx.compact('keep the plan')));
  await emit('probe');
  expect(await result).toBe('compacted');
  state.compact = 'failed';
  await emit('probe');
  expect(result!).rejects.toThrow('no model');
});

test('another harness started in a pane and folder an agent left is a new agent; the same harness carries it on', async () => {
  const registry = `${root}/agents.json`;
  const at = (harness: string): Start => ({ folder: '/home/u/Games', pane: 'w1:p1', session: 'test', harness });
  const omp = await claimAgent(at('omp'), () => false, registry);
  const pi = await claimAgent(at('pi'), () => false, registry);
  expect(pi.id).not.toBe(omp.id);
  expect((await claimAgent(at('pi'), () => false, registry)).id).toBe(pi.id);
  expect((await claimAgent(at('omp'), () => false, registry)).id).toBe(omp.id);
});
