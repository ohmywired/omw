import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { placeHooks } from '../commands/install.ts';
import { lastWords } from '../lib/conversation.ts';
import { runHook, waitForMessages, type HookInput, type HookSurroundings } from '../lib/hooks.ts';
import { readRegistry } from '../lib/registry.ts';
import { delivered, presenceOf, queued, queueMessage, type Sender } from '../lib/spool.ts';
import { scratchDir } from './scratch.ts';

let root: string;
let around: HookSurroundings;
beforeEach(() => {
  root = scratchDir('claude');
  around = {
    env: { HERDR_PANE_ID: 'w1:p1', CLAUDE_CODE_ENTRYPOINT: 'cli' },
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
const input = (event: string, more: Partial<HookInput> = {}): HookInput => ({ hook_event_name: event, session_id: 's1', transcript_path: join(root, 's1.jsonl'), ...more });
const run = (event: string, more?: Partial<HookInput>) =>
  runHook('claude', input(event, more), around) as Promise<{ decision?: string; hookSpecificOutput: { additionalContext: string } } | null>;
const wait = () => waitForMessages('claude', input('Stop'), around);
const me = () => readRegistry(around.registry)[0]!;
const send = (text: string) => queueMessage(me().id, GEORGE, text, around.root);

test('an idle Claude Code is woken by the hook that waits, with a message sent before or while it waits', async () => {
  await run('SessionStart');
  send('before');
  expect(await wait()).toContain('\nbefore\n');
  const waiting = wait();
  send('while');
  expect(await waiting).toContain('\nwhile\n');
  expect(delivered(me().id, around.root).map((message) => message.delivered?.how)).toEqual(['woke', 'woke']);
});

test('the hook that waits leaves when a turn starts, and takes nothing after Esc', async () => {
  await run('SessionStart');
  const waiting = wait();
  // The turn takes over: what comes now is its own to take in.
  while (!(await Bun.file(join(around.root, me().id, 'waiter.json')).exists())) await Promise.resolve();
  await run('UserPromptSubmit');
  send('mid-turn');
  expect(await waiting).toBeNull();
  expect((await run('PostToolUse'))!.hookSpecificOutput.additionalContext).toContain('\nmid-turn\n');
  await run('Interrupt');
  send('after Esc');
  expect(queued(me().id, around.root)).toHaveLength(1);
  await run('UserPromptSubmit');
  const stopped = await run('Stop');
  expect(stopped!.decision).toBeUndefined();
  expect(stopped!.hookSpecificOutput.additionalContext).toContain('\nafter Esc\n');
});

test('compacting in the middle of a turn gives the same instructions again, and leaves the agent working', async () => {
  const started = await run('SessionStart', { source: 'startup' });
  await run('UserPromptSubmit');
  expect(await run('SessionStart', { source: 'compact' })).toEqual(started);
  expect(presenceOf(me().id, around.root)!.state).toBe('working');
});

test('claude -p and a subagent get no identity and no messages', async () => {
  await run('SessionStart');
  send('for the main agent');
  expect(await run('PostToolUse', { agent_id: 'sub' })).toBeNull();
  expect(queued(me().id, around.root)).toHaveLength(1);
  around.env = { ...around.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  around.pid = 1;
  expect(await run('SessionStart', { transcript_path: join(root, 's2.jsonl') })).toBeNull();
  expect(readRegistry(around.registry)).toHaveLength(1);
  // It would hold `claude -p` open for as long as it looked for an identity.
  const started = performance.now();
  expect(await wait()).toBeNull();
  expect(performance.now() - started).toBeLessThan(1000);
});

test("Claude Code's settings keep everything of the person's, with our hooks and permissions added once and removed", () => {
  const path = join(root, 'settings.json');
  const theirs = { model: 'opus', permissions: { allow: ['Bash(ls:*)'], deny: ['Read(.env)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'beep' }] }] } };
  writeFileSync(path, JSON.stringify(theirs));
  const command = '"/home/u/.local/bin/omw" hook claude';
  expect(placeHooks(path, 'claude', command)).toStartWith('wrote ');
  expect(placeHooks(path, 'claude', command)).toStartWith('unchanged ');
  const ours = JSON.parse(readFileSync(path, 'utf8'));
  expect(ours.hooks.Stop).toHaveLength(2);
  expect(ours.hooks.Stop[1].hooks[1]).toMatchObject({ command: `${command} wait`, asyncRewake: true });
  expect(ours.permissions.allow).toContain('Bash(omw msg:*)');
  expect(placeHooks(path, 'claude', null)).toStartWith('removed ');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(theirs);

  // Where there was nothing, nothing is left, not even empty lists.
  const bare = join(root, 'bare.json');
  placeHooks(bare, 'claude', command);
  placeHooks(bare, 'claude', null);
  expect(JSON.parse(readFileSync(bare, 'utf8'))).toEqual({});
});

test('what a Claude Code last said is read from its conversation', () => {
  const file = join(root, 's1.jsonl');
  const record = (type: string, content: unknown) => JSON.stringify({ type, message: { ...(type === 'assistant' ? { type: 'message' } : {}), role: type, content } });
  writeFileSync(file, `${record('user', 'go')}\n${record('assistant', [{ type: 'text', text: 'the map is done' }])}\n${record('assistant', [{ type: 'tool_use', name: 'Bash' }])}\n`);
  expect(lastWords(file).text).toBe('the map is done');
});
