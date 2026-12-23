import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeProblem, modFiles, placePermissions } from '../commands/install.ts';
import { lastWords } from '../lib/conversation.ts';
import { scratchDir } from './scratch.ts';

let root: string;
beforeEach(() => (root = scratchDir('claude')));
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Hook = ($: object, event: object, next: (event: object) => Promise<object>) => Promise<object>;

/** Claude Code running the mod as install writes it: what the mod did, what it told the inbox, and a way to order it. */
async function claude(turns = 0) {
  const file = modFiles(root).find(([path]) => path.endsWith('register.js'))![1];
  const path = join(root, 'register.mjs');
  writeFileSync(path, file);
  // A module of its own for each session, as install wrote it.
  const { register } = await import(`${path}?${Math.random()}`);
  const hooks = new Map<string, Hook>();
  register((name: string, matcher: object | Hook, hook?: Hook) => {
    hooks.set(name, hook ?? (matcher as Hook));
    return { catch: () => {} };
  });
  const told: Record<string, unknown>[] = [];
  const did: unknown[][] = [];
  const orders: PromiseWithResolvers<object>[] = [Promise.withResolvers()];
  let read = 0;
  const session = { file: '/c/1.jsonl', drop: undefined as string | undefined };
  const $ = {
    plugin: { name: 'omw' },
    clock: { after: (_ms: number, then: () => void) => void setTimeout(then, 1), sleep: () => new Promise(() => {}) },
    process: {
      hookEnv: async () => ({ CLAUDE_PID: '42' }),
      open: async () => ({ token: 1 }),
      send: async ({ text }: { text: string }) => void told.push(JSON.parse(text)),
      read: () => orders[read++]!.promise,
    },
    prompt: {
      read: async () => ({ text: '', cursor: 0 }),
      submit: async (args: object) => (did.push(['submit', args]), session.drop ? { drop: session.drop } : { text: '' }),
      fill: async (args: object) => void did.push(['fill', args]),
    },
    session: {
      info: async () => ({ transcriptPath: session.file }),
      turns: async () => turns,
      append: async ({ message }: { message: { content: { text: string }[] } }) => void did.push(['append', message.content[0]!.text]),
      compact: async () => ({ messages: [], tokensBefore: 42_000 }),
    },
    turn: { abort: async (args: object) => void did.push(['abort', args]) },
    ui: {
      invalidate: () => {},
      status: () => {},
      resolve: () => ({ Text: ({ children }: { children: string[] }) => ({ shown: children[0] }) }),
      toast: (text: string) => void did.push(['toast', text]),
    },
  };
  const fire = (name: string, event: object) => hooks.get(name)!($, event, async (passed) => passed);
  const order = async (what: object) => {
    orders.push(Promise.withResolvers());
    orders.at(-2)!.resolve({ stream: 'stdout', text: `${JSON.stringify(what)}\n` });
    await Bun.sleep(5);
  };
  const context = async () => ((await fire('prompt.context', { blocks: [] })) as { blocks: { text: string }[] }).blocks.map((block) => block.text);
  return { fire, order, context, told, did, session };
}

test('its status line fits the pane: the groups go first, then whose message it works on, its name last', async () => {
  const { fire, order } = await claude();
  await fire('session.start', { isInteractive: true });
  const shown = async (maxColumns: number) => ((await fire('ui.render', { props: { maxColumns } })) as { shown?: string }).shown;
  await order({ do: 'status', text: '🧀 Brie · atlas · ✉ from Gouda' });
  expect(await shown(80)).toBe('🧀 Brie · atlas · ✉ from Gouda');
  expect(await shown(25)).toBe('🧀 Brie · ✉ from Gouda');
  expect(await shown(10)).toBe('🧀 Brie');
  expect(await shown(3)).toBeUndefined();
  await order({ do: 'status', text: '🧀 Brie · atlas' });
  expect(await shown(12)).toBe('🧀 Brie');
});

test('a new conversation gets the instructions with its first request, and after a compaction or /clear, once each', async () => {
  const { fire, order, context, told, did, session } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada' });
  expect(told[0]).toEqual({ is: 'start', pid: 42, conversation: '/c/1.jsonl' });
  expect(await context()).toEqual(['you are Ada']);
  // Its groups changed: the conversation holds the old text, so the new one is added.
  await order({ do: 'instruct', text: 'you are Ada, in atlas' });
  expect(did).toEqual([['append', 'you are Ada, in atlas']]);
  await order({ do: 'compact', id: 1, instructions: '' });
  expect(told.slice(-2)).toEqual([{ is: 'compacted', tokensBefore: 42_000 }, { is: 'answer', id: 1 }]);
  expect(await context()).toEqual(['you are Ada, in atlas']);
  session.file = '/c/2.jsonl';
  await fire('session.end', { reason: 'clear' });
  await Bun.sleep(10);
  expect(told.at(-1)).toEqual({ is: 'opened', conversation: '/c/2.jsonl' });
  expect(did).toHaveLength(1);
});

test("a resumed conversation, which holds the last session's instructions, gets the new ones at once", async () => {
  const { fire, order, did } = await claude(3);
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada, mark 2' });
  expect(did).toEqual([['append', 'you are Ada, mark 2']]);
});

test("the person's prompt and typing are told, a plugin's are not; a message Claude Code drops is answered as an error", async () => {
  const { fire, order, told, did, session } = await claude();
  await fire('session.start', { isInteractive: true });
  await Bun.sleep(5);
  told.length = 0;
  await fire('prompt.edit', { text: 'half a thought' });
  await fire('prompt.submit', { origin: { kind: 'composer' }, text: 'go' });
  await fire('prompt.submit', { origin: { kind: 'plugin', name: 'other' }, text: 'not his' });
  await fire('turn.start', { turnId: 'u1' });
  await fire('turn.start', { turnId: 'sub', agentId: 'a1' });
  expect(told).toEqual([{ is: 'edited', text: 'half a thought' }, { is: 'typed', text: 'go' }, { is: 'turn', on: true }]);
  await order({ do: 'abort', id: 1 });
  expect(did.at(-1)).toEqual(['abort', { turnId: 'u1' }]);
  session.drop = 'the session was stopped';
  await order({ do: 'submit', id: 2, text: 'hello', aside: true });
  expect(did.at(-1)).toEqual(['submit', { text: 'hello', wait: false }]);
  expect(told.at(-1)).toEqual({ is: 'answer', id: 2, error: 'the session was stopped' });
});

test('claude -p starts no inbox and waits for none', async () => {
  const { fire, context, told } = await claude();
  await fire('session.start', { isInteractive: false });
  expect(await context()).toEqual([]);
  expect(told).toEqual([]);
});

test("Claude Code's settings keep everything of the person's, with our permissions added once and removed", () => {
  const path = join(root, 'settings.json');
  const theirs = { model: 'opus', permissions: { allow: ['Bash(ls:*)'], deny: ['Read(.env)'] }, hooks: { Stop: [] } };
  writeFileSync(path, JSON.stringify(theirs));
  expect(placePermissions(path, true)).toStartWith('wrote ');
  expect(placePermissions(path, true)).toStartWith('unchanged ');
  expect(JSON.parse(readFileSync(path, 'utf8')).permissions.allow).toContain('Bash(omw msg:*)');
  expect(placePermissions(path, false)).toStartWith('removed ');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(theirs);
  // Where there was nothing, nothing is left.
  const bare = join(root, 'bare.json');
  placePermissions(bare, true);
  placePermissions(bare, false);
  expect(JSON.parse(readFileSync(bare, 'utf8'))).toEqual({});
});

test('a Claude Code whose mods cannot hold a process open is named as too old', () => {
  expect(claudeProblem('2.1.336 (Claude Code)')).toBeNull();
  expect(claudeProblem('2.2.0 (Claude Code)')).toBeNull();
  expect(claudeProblem('3.0.1')).toBeNull();
  expect(claudeProblem('2.1.335 (Claude Code)')).toContain('claude update');
  expect(claudeProblem('')).toBeNull();
});

test('what a Claude Code last said is read from its conversation', () => {
  const file = join(root, 's1.jsonl');
  const record = (type: string, content: unknown) => JSON.stringify({ type, message: { ...(type === 'assistant' ? { type: 'message' } : {}), role: type, content } });
  writeFileSync(file, `${record('user', 'go')}\n${record('assistant', [{ type: 'text', text: 'the map is done' }])}\n${record('assistant', [{ type: 'tool_use', name: 'Bash' }])}\n`);
  expect(lastWords(file).text).toBe('the map is done');
});
