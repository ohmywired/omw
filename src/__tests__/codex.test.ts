import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { placeHooks } from '../commands/install.ts';
import { lastWords } from '../lib/conversation.ts';
import { besideCodex, serverArgs, type Client } from '../codex/launch.ts';
import { inputOf } from '../codex/screen.ts';
import type { Bridge, BridgeOptions } from '../lib/bridge.ts';
import { runHook, SHARED_SERVER, wakeIdle, type HookSurroundings } from '../lib/hooks.ts';
import { editGroups, readRegistry } from '../lib/registry.ts';
import { delivered, presenceOf, queued, queueMessage, type Sender } from '../lib/spool.ts';
import { scratchDir } from './scratch.ts';

let root: string;
let around: HookSurroundings;
let transcript: string;
beforeEach(() => {
  root = scratchDir('codex');
  const day = join(root, 'home', 'sessions', '2026', '12', '22');
  mkdirSync(day, { recursive: true });
  transcript = join(day, 'rollout-t1.jsonl');
  writeFileSync(transcript, '{"type":"session_meta","payload":{"id":"t1","source":"cli"}}\n');
  around = {
    env: { HERDR_PANE_ID: 'w1:p1' },
    folder: root,
    root: join(root, 'inbox'),
    registry: join(root, 'agents.json'),
    workspaceLabel: async () => 'games',
    inPane: () => true,
    pid: process.pid,
    shared: false,
    plugins: async () => [],
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const GEORGE: Sender = { kind: 'agent', from: 'AgentGeorge', fromId: 'omw_george', fromGroup: 'personal' };
const run = (event: string, file: string = transcript, thread = 't1') =>
  runHook({ hook_event_name: event, session_id: thread, transcript_path: file }, around) as Promise<{
    decision?: string;
    reason?: string;
    systemMessage?: string;
    hookSpecificOutput?: { additionalContext: string };
  } | null>;
const me = () => readRegistry(around.registry)[0]!;
const send = (text: string) => queueMessage(me().id, GEORGE, text, around.root);

test('a Codex gets an identity and its instructions once, and again when its groups change', async () => {
  const started = await run('SessionStart');
  expect(me()).toMatchObject({ harness: 'codex', conversation: transcript, pane: 'w1:p1' });
  expect(started!.hookSpecificOutput!.additionalContext).toContain(`You are ${me().handle}: you can message other agents`);
  expect(await run('UserPromptSubmit')).toBeNull();
  await editGroups(me().id, 'atlas', true, around.registry);
  expect((await run('UserPromptSubmit'))!.hookSpecificOutput!.additionalContext).toContain('in the group atlas');
});

test('a working Codex takes messages in after a tool call, or goes on with them as its turn ends', async () => {
  await run('SessionStart');
  await run('UserPromptSubmit');
  expect(await run('PostToolUse')).toBeNull();
  send('first');
  expect((await run('PostToolUse'))!.hookSpecificOutput!.additionalContext).toContain('\nfirst\n');
  send('second');
  const stopped = await run('Stop');
  expect(stopped).toMatchObject({ decision: 'block', reason: expect.stringContaining('\nsecond\n') });
  expect(presenceOf(me().id, around.root)!.state).toBe('working');
  expect(await run('Stop')).toBeNull();
  expect(presenceOf(me().id, around.root)!.state).toBe('idle');
  await run('SessionEnd');
  expect(presenceOf(me().id, around.root)).toBeNull();
});

test('a notice goes in a Codex as a turn starts or after a tool call, and neither wakes it nor keeps it going', async () => {
  await run('SessionStart');
  const notice = (text: string) => queueMessage(me().id, { kind: 'agent', from: 'AgentGeorge', fromId: 'omw_george', fromGroup: null }, text, around.root, undefined, undefined, true);
  notice('one');
  const sent: string[] = [];
  await wakeIdle(me(), around.root, async (_, text) => void sent.push(text));
  expect(sent).toEqual([]);
  expect((await run('UserPromptSubmit'))!.hookSpecificOutput!.additionalContext).toContain('\none\n');
  notice('two');
  expect(await run('Stop')).toBeNull();
  expect(queued(me().id, around.root)).toHaveLength(1);
  await run('UserPromptSubmit');
  notice('three');
  expect((await run('PostToolUse'))!.hookSpecificOutput!.additionalContext).toContain('\nthree\n');
});

test('an idle Codex is woken by the sender with all that waits; not while it works, nor after Esc; a failure keeps them', async () => {
  await run('SessionStart');
  const sent: string[][] = [];
  const queue = async (...args: string[]) => void sent.push(args);
  await run('UserPromptSubmit');
  send('one');
  await wakeIdle(me(), around.root, queue);
  expect(sent).toEqual([]);
  await run('Interrupt');
  await wakeIdle(me(), around.root, queue);
  expect(sent).toEqual([]);
  // The person's next prompt lets them in: here its turn ends before the second is sent.
  await run('UserPromptSubmit');
  expect((await run('Stop'))!.reason).toContain('\none\n');
  await run('Stop');
  send('two');
  send('three');
  await expect(wakeIdle(me(), around.root, () => Promise.reject(new Error('no codex')))).rejects.toThrow('no codex');
  expect(queued(me().id, around.root)).toHaveLength(2);
  expect(presenceOf(me().id, around.root)!.state).toBe('idle');
  // He is writing to it: they wait.
  await wakeIdle(me(), around.root, queue, async () => 'half a thought');
  expect(sent).toEqual([]);
  await wakeIdle(me(), around.root, queue);
  expect(sent).toEqual([['t1', expect.stringMatching(/\ntwo\n[^]*\nthree\n/), join(root, 'home')]]);
  expect(delivered(me().id, around.root).map((message) => message.delivered?.how)).toEqual(['aside', 'woke', 'woke']);
});

test('/clear and a resume carry the agent on; codex exec, the shared server and no pane get no identity', async () => {
  await run('SessionStart');
  const { id } = me();
  const next = join(root, 'home', 'sessions', '2026', '12', '22', 'rollout-t2.jsonl');
  await run('SessionStart', next, 't2');
  expect(readRegistry(around.registry)).toEqual([expect.objectContaining({ id, conversation: next })]);
  await run('SessionEnd', next, 't2');
  around.env = { HERDR_PANE_ID: 'w9:p9' };
  await run('SessionStart', next, 't2');
  expect(readRegistry(around.registry)).toEqual([expect.objectContaining({ id, pane: 'w9:p9' })]);

  around.pid = 1;
  const exec = join(root, 'exec.jsonl');
  writeFileSync(exec, '{"type":"session_meta","payload":{"id":"t3","source":"exec"}}\n');
  expect(await run('SessionStart', exec, 't3')).toBeNull();
  around.shared = true;
  expect(await run('SessionStart', join(root, 'other.jsonl'), 't4')).toEqual({ systemMessage: SHARED_SERVER });
  around.env = {};
  expect(await run('SessionStart', join(root, 'other.jsonl'), 't4')).toBeNull();
  expect(readRegistry(around.registry)).toHaveLength(1);
});

test("Codex's hooks.json keeps the person's own hooks, with ours added once and removed", () => {
  const path = join(root, 'home', 'hooks.json');
  const theirs = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'bash herdr.sh session', timeout: 10 }] }] } };
  writeFileSync(path, JSON.stringify(theirs));
  const command = '"/home/u/.local/bin/omw" hook codex';
  expect(placeHooks(path, command)).toStartWith('wrote ');
  const once = readFileSync(path, 'utf8');
  expect(JSON.parse(once).hooks.SessionStart).toHaveLength(2);
  expect(placeHooks(path, command)).toStartWith('unchanged ');
  expect(readFileSync(path, 'utf8')).toBe(once);
  expect(placeHooks(path, null)).toStartWith('removed ');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(theirs);
  expect(placeHooks(join(root, 'none.json'), null)).toBeNull();
  expect(existsSync(join(root, 'none.json'))).toBe(false);
});

test('what a Codex last said is read from its conversation', () => {
  const said = (role: string, type: string, text: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content: [{ type, text }] } });
  writeFileSync(transcript, `${said('user', 'input_text', 'go')}\n${said('assistant', 'output_text', 'the map is done')}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`);
  expect(lastWords(transcript).text).toBe('the map is done');
});

test("Codex's input box is read from its screen: what is typed, not what it shows when empty, nor a prompt already sent", () => {
  const sent = '\x1b[0m\x1b[1m\x1b[2m› \x1b[0mRun the tests\r\n\x1b[0m• ok\r\n';
  expect(inputOf(`${sent}\x1b[0m\x1b[1m› \x1b[0mhalf typed\r\n  GPT-6\r\n`)).toBe('half typed');
  expect(inputOf(`${sent}\x1b[0m\x1b[1m› \x1b[0m\x1b[2mAsk Codex to do anything\x1b[0m\r\n`)).toBe('');
  expect(inputOf(sent)).toBe('');
  expect(inputOf('')).toBe('');
});

test('the app server gets the options that configure the conversation, and no others', () => {
  expect(serverArgs(['resume', '-c', 'model="x"', '-m', 'gpt', '--enable', 'a', '--config=b=1', 'go'])).toEqual(['-c', 'model="x"', '--enable', 'a', '--config=b=1']);
});

test('beside a Codex: a prompt of the person, an Esc, a message to a working and an idle agent, a compaction', async () => {
  const heard: unknown[][] = [];
  const told: string[] = [];
  const calls: [string, Record<string, unknown>][] = [];
  let turn: object | undefined;
  let items: object[] = [];
  const answers: Record<string, () => unknown> = { 'thread/turns/list': () => ({ data: turn ? [turn] : [] }), 'thread/items/list': () => ({ data: items }) };
  const call = async (method: string, params: object) => {
    calls.push([method, { ...params }]);
    return answers[method]?.() ?? {};
  };
  let options!: BridgeOptions;
  const note = (name: string) => async (...args: unknown[]) => void heard.push([name, ...args]);
  /** What a plugin does as it hears that a turn ended. */
  let atEnd = () => {};
  const bridge: Bridge = {
    start: async () => true, turnStarted: note('started'), turnEnded: async (interrupted) => (heard.push(['ended', interrupted]), atEnd()), typed: note('typed'), edited: () => {},
    compacted: note('compacted'), opened: note('opened'), stop: note('stop'),
  };
  const beside = besideCodex({ client: { call, close: () => {} } as Client, pid: 7, look: async () => '', tell: (text) => told.push(text), bridge: (given) => ((options = given), bridge) });
  const thread = { id: 't1', ephemeral: false, parentThreadId: null, path: transcript, cwd: root, status: { type: 'idle' } };
  const status = (type: string) => beside.heard('thread/status/changed', { threadId: 't1', status: { type } });

  // One Codex runs for itself is not the agent's conversation.
  beside.heard('thread/started', { thread: { ...thread, id: 't0', ephemeral: true } });
  beside.heard('thread/started', { thread });
  await beside.settled();
  expect(options).toMatchObject({ harness: 'codex', pid: 7, conversation: transcript, folder: root });
  options.remote.instruct('who you are');
  expect(calls.at(-1)).toEqual(['thread/inject_items', expect.objectContaining({ threadId: 't1' })]);

  turn = { id: 'u1', status: 'inProgress', items: [{ type: 'userMessage', clientId: 'x', content: [{ type: 'text', text: 'go' }] }] };
  status('active');
  await beside.settled();
  await options.remote.submit('while it works', 'aside');
  expect(calls.at(-1)).toEqual(['turn/steer', expect.objectContaining({ expectedTurnId: 'u1' })]);
  await options.remote.abort();
  expect(calls.at(-1)).toEqual(['turn/interrupt', { threadId: 't1', turnId: 'u1' }]);
  turn = { ...turn, status: 'interrupted' };
  status('idle');
  await beside.settled();
  expect(heard).toEqual([['typed', 'go'], ['started'], ['ended', true]]);

  await options.remote.submit('a notice', 'notice');
  expect(calls.pop()).toEqual(['thread/inject_items', { threadId: 't1', items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a notice' }] }] }]);
  await options.remote.submit('wake up', 'wake');
  const [method, params] = calls.at(-1)!;
  expect(method).toBe('turn/start');
  // Its own message is not taken for the person's.
  heard.length = 0;
  turn = { id: 'u2', status: 'inProgress', items: [{ type: 'userMessage', clientId: params.clientUserMessageId, content: [] }] };
  status('active');
  await beside.settled();
  expect(heard).toEqual([['started']]);
  // Asked for as that turn ends, the compaction is the next turn's, not that one's.
  let compaction: Promise<void> | undefined;
  atEnd = () => void (compaction ??= options.remote.compact('keep the plan'));
  turn = { id: 'u2', status: 'completed', items: [] };
  status('idle');
  await beside.settled();

  heard.length = 0;
  turn = { id: 'u3', status: 'completed', items: [] };
  items = [{ turnId: 'u3', item: { type: 'contextCompaction' } }];
  status('active');
  status('idle');
  await compaction;
  expect(heard).toEqual([['started'], ['compacted', undefined], ['ended', false]]);
  // The instructions go in again.
  expect(calls.filter(([name]) => name === 'thread/inject_items')).toHaveLength(2);

  // One Codex gave up on fails, and says so once Codex has left the screen.
  const second = options.remote.compact('keep the plan');
  turn = { id: 'u4', status: 'completed', items: [] };
  status('active');
  status('idle');
  expect(second).rejects.toThrow('did not compact');
  await beside.settled();
  options.remote.notify('the routine stopped');
  expect(told).toEqual(['the routine stopped']);
});
