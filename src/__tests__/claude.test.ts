import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { followCompactions } from '../claude/compactions.ts';
import { checkMod, claudeProblem, modFiles, placePermissions } from '../commands/install.ts';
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
  const session = { file: '/c/1.jsonl', messages: Array.from({ length: turns }, (_, i) => ({ role: 'user', text: `old ${i}` })), box: '', drop: undefined as string | undefined };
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
      read: async () => ({ text: session.box, cursor: 0 }),
      submit: async (args: object) => (did.push(['submit', args]), session.drop ? { drop: session.drop } : { text: '' }),
      fill: async (args: object) => void did.push(['fill', args]),
    },
    session: {
      info: async () => ({ transcriptPath: session.file }),
      turns: async () => session.messages.length,
      messages: async () => session.messages.slice(),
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
  const fire = (name: string, event: object, next = async (passed: object) => passed) => hooks.get(name)!($, event, next);
  const order = async (what: object) => {
    orders.push(Promise.withResolvers());
    orders.at(-2)!.resolve({ stream: 'stdout', text: `${JSON.stringify(what)}\n` });
    await Bun.sleep(5);
  };
  /** A turn, as Claude Code runs it: its prompt is in the conversation as it starts. Returns what the mod did. */
  const turn = async (text = 'go on') => {
    const before = did.length;
    session.messages.push({ role: 'user', text });
    await fire('turn.start', { turnId: text });
    session.messages.push({ role: 'assistant', text: 'done' });
    await fire('turn.complete', {});
    return did.slice(before);
  };
  /** Loads `messages`, as /rewind does with those that stay. Returns what the mod did. */
  const load = async (messages: { role: string; text: string }[]) => {
    const before = did.length;
    session.messages = messages;
    await fire('session.load', { messages });
    return did.slice(before);
  };
  return { fire, order, turn, load, told, did, session };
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

test('a conversation gets the instructions as its first turn starts, once, with no prompt.context hook, which Team accounts skip', async () => {
  const { fire, order, turn, told, did } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada' });
  expect(told[0]).toEqual({ is: 'start', pid: 42, conversation: '/c/1.jsonl' });
  // Empty until the person sends something.
  expect(did).toEqual([]);
  expect(await turn()).toEqual([['append', 'you are Ada']]);
  expect(await turn()).toEqual([]);
  // Its groups changed: the conversation holds the old text, so the new one is added at once.
  await order({ do: 'instruct', text: 'you are Ada, in atlas' });
  expect(did.at(-1)).toEqual(['append', 'you are Ada, in atlas']);
  expect(await turn()).toEqual([]);
});

test('a first turn that starts before the inbox has said who the agent is waits for it', async () => {
  const { fire, order, did, session } = await claude();
  await fire('session.start', { isInteractive: true });
  let started = false;
  session.messages.push({ role: 'user', text: 'hi' });
  const start = fire('turn.start', { turnId: 'u0' }).then(() => (started = true));
  await Bun.sleep(5);
  expect(started).toBe(false);
  await order({ do: 'instruct', text: 'you are Ada' });
  await start;
  expect(did).toEqual([['append', 'you are Ada']]);
});

test('a compaction or /clear brings the instructions back once: with the next turn, or at once during one', async () => {
  const { fire, order, turn, load, told, did, session } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada' });
  await turn();
  await order({ do: 'compacted' });
  expect(did).toHaveLength(1);
  expect(await turn()).toEqual([['append', 'you are Ada']]);
  await fire('turn.start', { turnId: 'long' });
  await order({ do: 'compacted' });
  expect(did).toHaveLength(3);
  await fire('turn.complete', {});
  expect(await turn()).toEqual([]);
  session.file = '/c/2.jsonl';
  await fire('session.end', { reason: 'clear' });
  expect(await load([])).toEqual([]);
  await Bun.sleep(10);
  expect(told.at(-1)).toEqual({ is: 'opened', conversation: '/c/2.jsonl' });
  expect(await turn()).toEqual([['append', 'you are Ada']]);
});

test('a rewind to before the instructions brings them back at once, one to after them does not, a compaction between or not', async () => {
  const { fire, order, turn, load, session } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada' });
  await turn('go');
  await turn('go');
  expect(await load(session.messages.slice(0, 2))).toEqual([]);
  expect(await load([])).toEqual([['append', 'you are Ada']]);
  // They came in with this prompt, so go out with it.
  expect(await turn('again')).toEqual([]);
  expect(await load([])).toEqual([['append', 'you are Ada']]);
  await turn('one');
  await order({ do: 'compacted' });
  await turn('two');
  await turn('three');
  // What a rewind loads starts at the compaction.
  expect(await load(session.messages.slice(2, 4))).toEqual([]);
  expect(await load([{ role: 'user', text: 'summary' }])).toEqual([['append', 'you are Ada']]);
});

test('/resume to a conversation that holds other instructions gives it the present ones as it loads, once', async () => {
  const { fire, order, turn, load } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: 'you are Ada' });
  await turn();
  await fire('session.end', { reason: 'resume' });
  expect(await load([{ role: 'user', text: 'long ago' }])).toEqual([['append', 'you are Ada']]);
  expect(await turn()).toEqual([]);
});

test("compactions are heard from the conversation's file, each once: not those before, nor one a message quotes", async () => {
  const file = join(root, 'c.jsonl');
  const boundary = (preTokens: number) => `${JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens } })}\n`;
  writeFileSync(file, boundary(1));
  const heard: (number | undefined)[] = [];
  const following = followCompactions(file, async (tokensBefore) => void heard.push(tokensBefore));
  try {
    await following.look();
    expect(heard).toEqual([]);
    const second = boundary(2);
    appendFileSync(file, `${JSON.stringify({ type: 'user', message: { content: boundary(9) } })}\n${second.slice(0, 40)}`);
    await following.look();
    expect(heard).toEqual([]);
    appendFileSync(file, second.slice(40) + boundary(3));
    await Promise.all([following.look(), following.look()]);
    expect(heard).toEqual([2, 3]);
  } finally {
    following.stop();
  }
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
  await order({ do: 'instruct', text: '' });
  told.length = 0;
  await fire('prompt.edit', { text: 'half a thought' });
  await fire('prompt.submit', { origin: { kind: 'composer' }, text: 'go' });
  await fire('prompt.submit', { origin: { kind: 'plugin', name: 'other' }, text: 'not his' });
  await fire('turn.start', { turnId: 'u1' });
  await fire('turn.start', { turnId: 'sub', agentId: 'a1' });
  expect(told).toEqual([{ is: 'edited', text: 'half a thought' }, { is: 'typed', text: 'go' }, { is: 'edited', text: '' }, { is: 'turn', on: true }]);
  await order({ do: 'abort', id: 1 });
  expect(did.at(-1)).toEqual(['abort', { turnId: 'u1' }]);
  // A notice starts no turn, whenever it goes in.
  await order({ do: 'submit', id: 3, text: 'the stack moved', aside: true, notice: true });
  expect(did.at(-1)).toEqual(['append', 'the stack moved']);
  expect(told.at(-1)).toEqual({ is: 'answer', id: 3 });
  session.drop = 'the session was stopped';
  await order({ do: 'submit', id: 2, text: 'hello', aside: true });
  expect(did.at(-1)).toEqual(['submit', { text: 'hello', wait: false }]);
  expect(told.at(-1)).toEqual({ is: 'answer', id: 2, error: 'the session was stopped' });
});

test('once a prompt is sent, the input box is read again: text pasted and sent at once empties it unsaid, and new typing stays', async () => {
  const { fire, order, told, session } = await claude();
  await fire('session.start', { isInteractive: true });
  await order({ do: 'instruct', text: '' });
  const send = async (after: string) => {
    told.length = 0;
    session.box = 'pasted';
    await fire('prompt.change', { text: 'pasted' });
    await fire('prompt.submit', { origin: { kind: 'composer' }, text: 'pasted' }, async (passed) => ((session.box = after), passed));
    return told.at(-1);
  };
  expect(await send('')).toEqual({ is: 'edited', text: '' });
  expect(await send('and then')).toEqual({ is: 'edited', text: 'and then' });
  // A slash command is no prompt.
  session.box = '';
  await fire('command.run', { name: 'cost' });
  await Bun.sleep(5);
  expect(told.at(-1)).toEqual({ is: 'edited', text: '' });
});

test('claude -p starts no inbox and waits for none', async () => {
  const { fire, turn, told } = await claude();
  await fire('session.start', { isInteractive: false });
  expect(await turn()).toEqual([]);
  expect(told).toEqual([]);
});

test('a check of the installed mod names what is wrong: a Bun that moved, a file that is not this checkout\'s, no mod', () => {
  const place = (bun?: string) => {
    for (const [path, text] of modFiles(join(root, 'mod'), bun)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  };
  expect(checkMod(join(root, 'mod'))).toMatchObject({ lines: [expect.stringMatching(/^wrong  command: none/), expect.stringMatching(/^wrong  mod: missing/)], fix: 'omw install --claude' });
  place();
  expect(checkMod(join(root, 'mod'))).toMatchObject({ lines: [expect.stringMatching(/^ok     command: /), expect.stringMatching(/^ok     mod: /)], fix: null });
  // Another Bun that exists starts it as well.
  place('/bin/sh');
  expect(checkMod(join(root, 'mod')).fix).toBeNull();
  place(join(root, 'gone', 'bun'));
  expect(checkMod(join(root, 'mod'))).toMatchObject({ lines: [`wrong  command: ${join(root, 'gone', 'bun')} does not exist`, expect.stringMatching(/^ok /)], fix: 'omw install --claude' });
  place();
  appendFileSync(join(root, 'mod', 'hooks', 'register.js'), '// older\n');
  expect(checkMod(join(root, 'mod'))).toMatchObject({ lines: [expect.stringMatching(/^ok /), expect.stringMatching(/^wrong  mod: .*register\.js$/)], fix: 'omw install --claude' });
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
