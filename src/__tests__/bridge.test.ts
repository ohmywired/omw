import { afterEach, beforeEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createBridge, type Bridge, type Remote } from '../lib/bridge.ts';
import type { Plugin } from '../lib/plugins.ts';
import { readRegistry } from '../lib/registry.ts';
import { delivered, presenceOf, queueAutomation, queued, queueMessage, readDraft, readLog, type Sender } from '../lib/spool.ts';
import { scratchDir } from './scratch.ts';

let root: string;
let bridge: Bridge;
beforeEach(() => (root = scratchDir('bridge')));
afterEach(async () => {
  await bridge.stop();
  rmSync(root, { recursive: true, force: true });
});

const GEORGE: Sender = { kind: 'agent', from: 'AgentGeorge', fromId: 'omw_george', fromGroup: 'personal' };
const spool = () => join(root, 'inbox');
const me = () => readRegistry(join(root, 'agents.json'))[0]!;

/** A harness driven from beside it: what it was asked to do. `refuse` makes it turn messages down. */
async function start(more: Partial<Remote> = {}, plugin?: Plugin) {
  const asked: string[] = [];
  const shown = { status: '' as string | undefined, line: '' as string | undefined, notes: [] as string[], instructions: '' };
  const state = { refuse: false };
  const remote: Remote = {
    async submit(text, how) {
      asked.push(`${how}: ${text.split('\n')[1]}`);
      if (state.refuse) throw new Error('stopped');
    },
    abort: async () => void asked.push('abort'),
    async compact(instructions) {
      asked.push(`compact: ${instructions}`);
      await bridge.compacted(42_000);
    },
    fill: (text) => void asked.push(`fill: ${text}`),
    status: (text) => (shown.status = text),
    line: (text) => (shown.line = text),
    notify: (text) => void shown.notes.push(text),
    instruct: (text) => (shown.instructions = text),
    ...more,
  };
  bridge = createBridge({
    harness: 'claude', remote, pid: process.pid, conversation: join(root, 'c1.jsonl'), folder: root,
    surroundings: {
      env: { HERDR_PANE_ID: 'w1:p1', HERDR_SOCKET_PATH: '/x/sessions/test/herdr.sock' }, root: spool(), registry: join(root, 'agents.json'),
      inPane: () => true, workspaceLabel: async () => 'games', plugins: plugin ? [{ file: '/p/compact.ts', plugin }] : [],
    },
  });
  expect(await bridge.start()).toBe(true);
  return { asked, shown, state };
}

/** Resolves once `check` holds: the inbox looks four times a second. */
async function until(check: () => boolean) {
  for (const end = Date.now() + 3000; !check(); await Bun.sleep(20)) if (Date.now() > end) throw new Error('did not happen');
}
/** Long enough for the inbox to have looked twice. */
const looks = () => Bun.sleep(600);

test('it has a name, its instructions and its presence as it starts, before any prompt', async () => {
  const { shown } = await start();
  expect(me()).toMatchObject({ harness: 'claude', conversation: join(root, 'c1.jsonl'), pane: 'w1:p1' });
  expect(shown.instructions).toContain(`You are ${me().handle}`);
  expect(shown.status).toBe(me().handle);
  expect(presenceOf(me().id, spool())).toMatchObject({ pid: process.pid, state: 'idle' });
});

test('a message waits while the person writes, in view of him, and goes in once his input is empty', async () => {
  const { asked, shown } = await start();
  bridge.edited('refactor the parser so');
  queueMessage(me().id, GEORGE, 'the map is done', spool());
  await until(() => shown.line !== undefined && shown.line !== '');
  await looks();
  expect(asked).toEqual([]);
  expect(shown.line).toContain('1 message from AgentGeorge waiting');
  expect(readDraft(me().id, spool())!.text).toBe('refactor the parser so');
  bridge.edited('');
  await until(() => asked.length > 0);
  expect(asked).toEqual(['wake: the map is done']);
  expect(shown.line).toBeUndefined();
});

test('where the input box is read on demand, nothing goes in before it was seen empty', async () => {
  let text = 'half a thought';
  let looked = 0;
  const { asked } = await start({ look: async () => (looked++, text) });
  await looks();
  expect(looked).toBe(0);
  queueMessage(me().id, GEORGE, 'hello', spool());
  await until(() => looked > 1);
  expect(asked).toEqual([]);
  text = '';
  await until(() => asked.length > 0);
  expect(asked).toEqual(['wake: hello']);
});

test('a notice wakes nobody, and one still on its way as the turn ends is not given twice', async () => {
  const pending = Promise.withResolvers<void>();
  const { asked } = await start({ submit: async (text, how) => (asked.push(`${how}: ${text.split('\n')[1]}`), pending.promise) });
  queueMessage(me().id, GEORGE, 'the stack moved', spool(), undefined, undefined, true);
  await looks();
  expect(asked).toEqual([]);
  await bridge.turnStarted();
  await until(() => asked.length > 0);
  await bridge.turnEnded(false);
  await bridge.turnStarted();
  pending.resolve();
  await looks();
  expect(asked).toEqual(['notice: the stack moved']);
  expect(queued(me().id, spool())).toEqual([]);
});

test('after Esc a message waits until the person sends something, however long; one refused goes back in the queue', async () => {
  const { asked, state } = await start();
  await bridge.turnStarted();
  state.refuse = true;
  queueMessage(me().id, GEORGE, 'mid-turn', spool());
  await until(() => asked.length > 0);
  await bridge.turnEnded(true);
  await looks();
  expect(asked).toEqual(['aside: mid-turn']);
  expect(queued(me().id, spool())).toHaveLength(1);
  state.refuse = false;
  await bridge.typed('go on');
  await until(() => asked.length > 1);
  expect(asked[1]).toBe('wake: mid-turn');
  expect(delivered(me().id, spool())).toHaveLength(1);
});

test("a plugin's own code runs: it takes a message with data, stops the turn, compacts, and hears that it stands", async () => {
  const plugin: Plugin = {
    extension(pi, inbox) {
      let job = false;
      pi.on('session_compact', (event) => inbox.log({ event: 'compacted', text: JSON.stringify(event) }));
      pi.on('agent_end', async () => {
        if (!job) return;
        await inbox.context().compact('keep the plan');
        job = false;
        inbox.log({ event: 'done', text: '' });
      });
      return {
        take() {
          job = true;
          inbox.abort();
          return true;
        },
        holds: () => job,
      };
    },
  };
  const { asked } = await start({}, plugin);
  await bridge.turnStarted();
  queueAutomation(me().id, 'watch', 'compact now', { compact: true }, undefined, spool());
  await until(() => asked.includes('abort'));
  await bridge.turnEnded(true);
  await until(() => readLog(me().id, spool()).length === 2);
  expect(asked).toEqual(['abort', 'compact: keep the plan']);
  expect(readLog(me().id, spool()).map(({ event, text }) => `${event} ${text}`)).toEqual(['compacted {"compactionEntry":{"tokensBefore":42000}}', 'done ']);
  // Stopped by the plugin, not by the person: messages do not wait for him.
  queueMessage(me().id, GEORGE, 'next', spool());
  await until(() => asked.length > 2);
  expect(asked[2]).toBe('wake: next');
});
