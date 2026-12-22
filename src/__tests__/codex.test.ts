import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { placeHooks } from '../commands/install.ts';
import { lastWords } from '../lib/conversation.ts';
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
  runHook('codex', { hook_event_name: event, session_id: thread, transcript_path: file }, around) as Promise<{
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
  expect(started!.hookSpecificOutput!.additionalContext).toContain(`You are ${me().handle}, in the group personal`);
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
  expect(placeHooks(path, 'codex', command)).toStartWith('wrote ');
  const once = readFileSync(path, 'utf8');
  expect(JSON.parse(once).hooks.SessionStart).toHaveLength(2);
  expect(placeHooks(path, 'codex', command)).toStartWith('unchanged ');
  expect(readFileSync(path, 'utf8')).toBe(once);
  expect(placeHooks(path, 'codex', null)).toStartWith('removed ');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(theirs);
  expect(placeHooks(join(root, 'none.json'), 'codex', null)).toBeNull();
  expect(existsSync(join(root, 'none.json'))).toBe(false);
});

test('what a Codex last said is read from its conversation', () => {
  const said = (role: string, type: string, text: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content: [{ type, text }] } });
  writeFileSync(transcript, `${said('user', 'input_text', 'go')}\n${said('assistant', 'output_text', 'the map is done')}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`);
  expect(lastWords(transcript).text).toBe('the map is done');
});
