import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentJson } from '../commands/agents.ts';
import type { MessageJson } from '../commands/inbox.ts';
import { envVar } from '../lib/name.ts';
import { ENTRY } from '../lib/paths.ts';
import { PLUGIN_DIR, pluginProblem, type GroupRules, type Plugin, type PluginHooks, type PluginInbox, type Policy, type StartInfo } from '../lib/plugins.ts';
import { readRegistry, type AgentEntry } from '../lib/registry.ts';
import { markDelivered, queueMessage, readDraft, readLog, type LogEntry, type Message, type Presence } from '../lib/spool.ts';
import { createInbox, identifyAgent, membershipReader, type InboxContext, type InboxPi } from '../omp/extension.ts';
import { scratchDir } from './scratch.ts';

/**
 * What programs outside this repository build on, following `main` with no version: the plugin API, the commands a
 * script reads, and the files of the state folder. A test here that fails is a change that breaks them. Adding is free;
 * to rename, remove or change the meaning of something here is a decision, made by editing this file.
 */

/** True when `Has` has at least the fields of `Needs`, of the same types: a field removed, renamed or changed is an error of tsc. */
type Keeps<Has extends Needs, Needs> = true;

// Types, checked by tsc.
const kept: true[] = [
  true satisfies Keeps<StartInfo, { harness: string; folder: string; env: NodeJS.ProcessEnv; pane: string; socket: string | null; workspace: string | null; spaceLabel(): Promise<string | undefined> }>,
  true satisfies Keeps<Required<Pick<Plugin, 'groups' | 'admit' | 'mint' | 'extension'>>, {
    groups: Record<string, GroupRules>;
    admit(start: StartInfo): boolean | Promise<boolean>;
    mint(start: StartInfo): { role?: string; groups?: string[] } | undefined;
    extension(pi: InboxPi, inbox: PluginInbox): PluginHooks | undefined;
  }>,
  true satisfies Keeps<Required<GroupRules>, { closed: boolean; policy: Policy; unverified: 'deliver' | 'refuse'; context: string }>,
  true satisfies Keeps<Policy, { unverified: 'deliver' | 'refuse'; routes: Record<string, string[]> }>,
  true satisfies Keeps<Required<PluginHooks>, { take(message: Message): boolean; holds(): boolean }>,
  true satisfies Keeps<PluginInbox, {
    agent: AgentEntry; envelope(message: Message): string; context(): InboxContext; free(): boolean; send(message: Message): void; abort(): void;
    log(entry: { event: string; text: string; message?: string }): void;
  }>,
  true satisfies Keeps<AgentEntry, { id: string; handle: string; role: string | null; groups: string[]; folder: string; harness: string; pane: string | null; session: string | null; conversation?: string }>,
  true satisfies Keeps<Presence, { id: string; pid: number; pane: string | null; socket: string | null; state: 'idle' | 'working'; at: string }>,
  true satisfies Keeps<Message, {
    id: string; kind: 'agent' | 'automation' | 'unverified'; from: string; fromId: string | null; fromGroup: string | null; to: string; at: string; text: string;
    delivered?: { at: string; how: 'woke' | 'aside' | 'plugin' };
  }>,
  true satisfies Keeps<LogEntry, { at: string; event: string; text: string; message?: string }>,
];

let root: string;
const SOCKET = '/tmp/omw-contract-herdr/sessions/test/herdr.sock';
const ENV = { HERDR_PANE_ID: 'w1:p1', HERDR_SOCKET_PATH: SOCKET, HERDR_WORKSPACE_ID: 'w1' };
beforeEach(() => {
  root = scratchDir('contract');
  mkdirSync(join(root, 'box'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const spool = () => join(root, 'state', 'inbox');
const registry = () => join(root, 'state', 'agents.json');
const read = (...path: string[]) => JSON.parse(readFileSync(join(root, 'state', ...path), 'utf8'));

async function omw(...args: string[]) {
  const env = { PATH: process.env.PATH ?? '', [envVar('HOME')]: root, [envVar('STATE_DIR')]: join(root, 'state') };
  const proc = Bun.spawn(['bun', ENTRY, ...args], { cwd: join(root, 'box'), env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

/** An agent starting in the box folder, with `plugin`. */
function starting(plugin: Plugin) {
  return identifyAgent({ sessionManager: { getSessionFile: () => join(root, 'c1.jsonl') } }, {
    env: ENV, folder: join(root, 'box'), root: spool(), registry: registry(), plugins: [{ file: '/p/box.ts', plugin }], workspaceLabel: async () => 'boxes', inPane: () => true, harness: 'claude',
  });
}

test('mint gets what a start is, and gives a new agent its groups and role; admit keeps one out', async () => {
  expect(kept).not.toContain(false as never);
  let seen: StartInfo | undefined;
  const agent = await starting({ mint: (start) => ((seen = start), { groups: ['box-abc123', 'golden'], role: 'worker' }) });
  expect(agent).toMatchObject({ groups: ['box-abc123', 'golden'], role: 'worker', handle: expect.stringMatching(/^Worker[A-Z]/) });
  expect(seen).toMatchObject({ harness: 'claude', folder: join(root, 'box'), env: ENV, pane: 'w1:p1', socket: SOCKET, workspace: 'w1' });
  expect(await seen!.spaceLabel()).toBe('boxes');
  expect(await starting({ admit: () => false })).toBeNull();
});

test('the rules of a group are accepted as documented, and a wrong one is refused', () => {
  const policy = { unverified: 'refuse', routes: { captain: ['worker'], worker: ['captain'], automation: ['worker'], unregistered: [] } };
  expect(pluginProblem({ groups: { golden: { closed: true, policy, unverified: 'deliver', context: 'text' } }, admit() {}, mint() {}, extension() {} })).toBeNull();
  for (const rules of [{ closed: 1 }, { unverified: 'maybe' }, { policy: { routes: {} } }, { shut: true }]) expect(pluginProblem({ groups: { golden: rules } })).toBeString();
});

test('extension(pi, inbox): take gets each message with data and may keep it, holds makes the others wait; the files say what happened', async () => {
  const taken: Message[] = [];
  let holding = true;
  const plugin: Plugin = {
    extension(_pi, inbox) {
      inbox.log({ event: 'started', text: inbox.agent.handle });
      return { take: (message) => (taken.push(message), (message.data as { mine?: boolean }).mine === true), holds: () => holding };
    },
  };
  const sent: string[] = [];
  const handlers = new Map<string, (event: unknown, ctx: InboxContext) => unknown>();
  const pi: InboxPi = { on: (event, handler) => void handlers.set(event, handler), sendUserMessage: (text) => void sent.push(text) };
  const plugins = [{ file: '/p/box.ts', plugin }];
  const ctx: InboxContext = {
    hasUI: true, mode: 'tui', isIdle: () => true, abort() {}, compact: async () => {}, sessionManager: { getSessionFile: () => join(root, 'c1.jsonl') },
    ui: { getEditorText: () => '', setEditorText() {}, setWidget() {}, setStatus() {}, notify() {} },
  };
  const inbox = createInbox(pi, { identify: () => starting(plugin), membership: membershipReader(registry(), plugins), plugins, root: spool(), timers: false, pane: 'w1:p1', socket: SOCKET });
  handlers.get('session_start')!({}, ctx);
  await inbox.started;
  const { id, handle } = readRegistry(registry())[0]!;
  await omw('msg', handle, 'for the plugin', '--data', '{"mine":true}');
  await omw('msg', handle, 'for the agent');
  inbox.tick(true);
  expect(taken.map(({ text, data }) => [text, data])).toEqual([['for the plugin', { mine: true }]]);
  expect(sent).toEqual([]);
  holding = false;
  inbox.tick(true);
  expect(sent).toEqual([expect.stringMatching(/^<omw_[0-9a-z]{5} kind="unverified" from="[^"]+" at="\d\d-\d\d \d\d:\d\d">\nfor the agent\n<\/omw_/)]);

  expect(read('agents.json')).toEqual({ agents: [expect.objectContaining({ id, handle, role: null, groups: [], folder: join(root, 'box'), harness: 'claude', pane: 'w1:p1', session: 'test', conversation: join(root, 'c1.jsonl') })] });
  expect(id).toMatch(/^omw_[0-9a-z]{6}$/);
  expect(read('inbox', id, 'presence.json')).toMatchObject({ id, pid: process.pid, pane: 'w1:p1', socket: SOCKET, state: 'idle', at: expect.any(String) });
  const [first, second] = readdirSync(join(spool(), id, 'delivered')).sort().map((name) => read('inbox', id, 'delivered', name));
  expect(first).toMatchObject({ kind: 'unverified', fromId: null, fromGroup: null, to: id, text: 'for the plugin', delivered: { at: expect.any(String), how: 'plugin' } });
  expect(second).toMatchObject({ id: expect.any(String), from: expect.any(String), at: expect.any(String), text: 'for the agent', delivered: { how: 'woke' } });
  expect(readFileSync(join(spool(), id, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([{ at: expect.any(String), event: 'started', text: handle }]);
  expect(readLog(id, spool())).toHaveLength(1);
  expect(readDraft(id, spool())).toMatchObject({ text: '', version: expect.any(Number), at: expect.any(String) });
  inbox.stop();
});

test('agents --json and inbox --json', async () => {
  const agent = (id: string, handle: string, groups: string[]): AgentEntry => ({ id, handle, role: null, groups, folder: join(root, 'box'), harness: 'omp', created: '', pane: 'w1:p1', session: 'test' });
  mkdirSync(join(spool(), 'omw_ada000'), { recursive: true });
  writeFileSync(registry(), JSON.stringify({ agents: [{ ...agent('omw_ada000', 'AgentAda', ['golden']), role: 'captain', conversation: join(root, 'c.jsonl') }, agent('omw_bob000', 'AgentBob', [])] }));
  writeFileSync(join(root, 'c.jsonl'), `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Line one.\nLine two.' }] } })}\n`);
  writeFileSync(join(spool(), 'omw_ada000', 'presence.json'), JSON.stringify({ id: 'omw_ada000', pid: process.pid, pane: 'w1:p1', socket: SOCKET, state: 'working', at: '' }));
  const ada: AgentJson = {
    id: 'omw_ada000', handle: 'AgentAda', role: 'captain', groups: ['golden'], folder: join(root, 'box'), harness: 'omp', pane: 'w1:p1', session: 'test',
    conversation: join(root, 'c.jsonl'), running: true, state: 'working', waiting: 0, lastSaid: { text: 'Line one.\nLine two.', recap: null },
  };
  const bob: AgentJson = { ...ada, id: 'omw_bob000', handle: 'AgentBob', role: null, groups: ['personal'], conversation: null, running: false, state: null, lastSaid: { text: null, recap: null } };
  const agents = async (...args: string[]) => JSON.parse((await omw('agents', '--json', ...args)).stdout);
  // Those not running only with --all, or while messages wait for them.
  expect(await agents()).toEqual({ you: null, agents: [ada] });
  expect(await agents('--all')).toEqual({ you: null, agents: [ada, bob] });
  expect(await agents('--all', '--group', 'personal')).toEqual({ you: null, agents: [bob] });
  expect(await agents('--group', 'none-here')).toEqual({ you: null, agents: [] });

  await omw('msg', 'AgentAda', 'one', '--automation', 'nightly');
  await omw('msg', '--group', 'personal', '--no-wake', 'two');
  expect((await agents()).agents.map(({ handle, waiting }: AgentJson) => [handle, waiting])).toEqual([['AgentAda', 1], ['AgentBob', 1]]);
  markDelivered('omw_ada000', readdirSync(join(spool(), 'omw_ada000', 'queue'))[0]!.replace('.json', ''), spool(), 'aside');
  const messages = async (...args: string[]) => JSON.parse((await omw('inbox', '--json', ...args)).stdout).messages as MessageJson[];
  const [one, two] = await messages();
  expect(one).toEqual({
    id: expect.any(String), kind: 'automation', from: 'nightly', fromId: null, to: 'AgentAda', toId: 'omw_ada000', group: null, notice: false,
    at: expect.any(String), state: 'delivered', delivered: { at: expect.any(String), how: 'aside' }, text: 'one',
  });
  expect(two).toMatchObject({ kind: 'unverified', to: 'AgentBob', notice: true, state: 'waiting', delivered: null, text: 'two' });
  expect(await messages('AgentBob')).toEqual([two!]);
  expect(await messages('--group', 'golden')).toEqual([one!]);
  // From an agent: under its name now, and the group it went through.
  queueMessage('omw_ada000', { kind: 'agent', from: 'OldBob', fromId: 'omw_bob000', fromGroup: 'golden' }, 'three', spool());
  expect((await messages('AgentAda')).at(-1)).toMatchObject({ kind: 'agent', from: 'AgentBob', fromId: 'omw_bob000', group: 'golden', state: 'waiting' });
});

test('omw groups is the check that the plugins of a folder load', async () => {
  mkdirSync(join(root, 'box', PLUGIN_DIR), { recursive: true });
  const file = join(root, 'box', PLUGIN_DIR, 'mcpm.ts');
  writeFileSync(file, `export default { mint: (start) => ({ groups: ['golden'] }), groups: { golden: { closed: true } } };`);
  expect(await omw('groups')).toMatchObject({ code: 0, stderr: '', stdout: expect.stringMatching(/golden\s+0\s+0\s+closed/) });
  writeFileSync(file, 'export default { mint: 1 };');
  expect(await omw('groups')).toMatchObject({ code: 1, stderr: expect.stringContaining(`${file}: "mint" is not a function`) });
});
