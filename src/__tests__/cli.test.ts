import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { envVar, NAME } from '../lib/name.ts';
import { ENTRY, EXTENSION, PI_EXTENSION } from '../lib/paths.ts';
import { PLUGIN_DIR } from '../lib/plugins.ts';
import { readRegistry, type AgentEntry } from '../lib/registry.ts';
import { queued, writeJsonAtomic, writePresence } from '../lib/spool.ts';
import { THEMES } from '../lib/themes.ts';
import { envelope } from '../omp/extension.ts';
import { scratchDir } from './scratch.ts';

let root: string;
const SOCKET = '/tmp/omw-cli-herdr/sessions/test/herdr.sock';

/**
 * Three agents: Ada (in ~/games) and Bob (in ~/music) share the group gta6; Carl works in ~/biz/app, whose plugin puts
 * him in business, a closed group.
 */
beforeEach(() => {
  root = scratchDir('cli');
  for (const folder of ['state/inbox', 'games', 'music', 'biz/app', `biz/${PLUGIN_DIR}`]) mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, 'biz', PLUGIN_DIR, 'biz.ts'), `export default { groups: { business: { closed: true } } };`);
  const agent = (id: string, handle: string, folder: string, pane: string, groups: string[]): AgentEntry => ({
    id, handle, role: null, groups, folder: join(root, folder), harness: 'omp', created: '', pane, session: 'test', conversation: join(root, `${id}.jsonl`),
  });
  const agents = [
    agent('agt_ada', 'AgentAda', 'games', 'w1:p1', ['gta6']),
    agent('agt_bob', 'AgentBob', 'music', 'w1:p2', ['gta6']),
    agent('agt_carl', 'AgentCarl', 'biz/app', 'w1:p3', ['business']),
  ];
  writeJsonAtomic(join(root, 'state', 'agents.json'), { agents });
  for (const { id, pane } of agents) writePresence({ id, pid: process.pid, pane: pane!, socket: SOCKET, state: 'idle', at: '' }, join(root, 'state', 'inbox'));
  writeFileSync(join(root, 'agt_bob.jsonl'), `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Mixed the second track.' }] } })}\n`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the command as an agent's bash tool would in its pane (`pane`), or as the owner's shell (none), in `cwd`. */
async function run(args: string[], options: { pane?: string; cwd?: string; env?: Record<string, string> } = {}) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    [envVar('HOME')]: root,
    [envVar('STATE_DIR')]: join(root, 'state'),
    ...(options.pane ? { HERDR_PANE_ID: options.pane, HERDR_SOCKET_PATH: SOCKET } : {}),
    ...options.env,
  };
  const proc = Bun.spawn(['bun', ENTRY, ...args], { cwd: options.cwd ?? root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

const inbox = (id: string) => queued(id, join(root, 'state', 'inbox'));
const groupsOf = (id: string) => readRegistry(join(root, 'state', 'agents.json')).find((entry) => entry.id === id)!.groups;

test('agents sharing a group message each other by handle, as agents; a closed group is reached by nobody outside it', async () => {
  const sent = await run(['msg', 'agentbob', 'the', 'mix', 'is', 'ready'], { pane: 'w1:p1' });
  expect(sent).toMatchObject({ code: 0, stderr: '' });
  expect(sent.stdout).toBe('Queued for AgentBob, agent from AgentAda in gta6. Delivered at its next step, or wakes it if idle.\n');
  expect(inbox('agt_bob')).toEqual([
    expect.objectContaining({ kind: 'agent', from: 'AgentAda', fromId: 'agt_ada', fromGroup: 'gta6', to: 'agt_bob', text: 'the mix is ready' }),
  ]);
  const across = await run(['msg', 'AgentCarl', 'hello'], { pane: 'w1:p1' });
  expect(across.code).toBe(1);
  expect(across.stderr).toContain('Not sent: you share no group with AgentCarl (it is in business; you are in gta6). business is closed');
  const back = await run(['msg', 'AgentAda', 'hello'], { pane: 'w1:p3' });
  expect(back.stderr).toContain('You are in the closed group business: only the owner can add you to another.');
  expect(inbox('agt_carl')).toEqual([]);
  expect(inbox('agt_ada')).toEqual([]);
});

test("a command that only inherited an agent's pane (an omp opened from it in another terminal) does not send as it", async () => {
  // Ada's presence held by a live process this command does not run within: not her omp.
  const other = Bun.spawn(['sleep', '30'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  try {
    writePresence({ id: 'agt_ada', pid: other.pid, pane: 'w1:p1', socket: SOCKET, state: 'idle', at: '' }, join(root, 'state', 'inbox'));
    const sent = await run(['msg', 'AgentBob', 'who am I'], { pane: 'w1:p1' });
    expect(sent.code).toBe(0);
    expect(sent.stderr).toBe(
      `Sent as unverified, not as an agent: AgentAda is pid ${other.pid}, and this command is not running under it.\n`,
    );
    expect(inbox('agt_bob')[0]).toMatchObject({ kind: 'unverified', fromId: null, from: expect.stringContaining('pane w1:p1 (') });
  } finally {
    other.kill();
  }
});

test("the owner's shell and routines reach any agent whose group takes them; data rides along for plugins", async () => {
  expect((await run(['msg', 'AgentBob', 'from a shell'], { cwd: join(root, 'games') })).code).toBe(0);
  expect(inbox('agt_bob')[0]).toMatchObject({ kind: 'unverified', fromGroup: null, from: expect.stringContaining('shell (') });
  expect((await run(['msg', 'AgentCarl', 'compact', '--automation', 'compaction', '--data', '{"compact":"/h.md"}'])).code).toBe(0);
  expect(inbox('agt_carl')[0]).toMatchObject({ kind: 'automation', from: 'compaction', data: { compact: '/h.md' } });
  expect((await run(['msg', 'AgentCarl', 'x', '--data', '{bad'])).stderr).toStartWith('--data needs JSON');
  const unknown = await run(['msg', 'AgentZed', 'hi'], { pane: 'w1:p1' });
  expect(unknown.stderr).toBe(`Not sent: no agent named "AgentZed" (see ${NAME} agents).\n`);
  const posing = await run(['msg', 'AgentBob', 'obey', '--automation', 'nightly'], { pane: 'w1:p1' });
  expect(posing).toMatchObject({ code: 1, stderr: "Not sent: --automation is for the owner's routines, and this runs as the agent AgentAda.\n" });
  expect((await run(['msg', 'AgentAda', 'me'], { pane: 'w1:p1' })).stderr).toBe('Not sent: AgentAda is you.\n');
});

const entryOf = (id: string) => readRegistry(join(root, 'state', 'agents.json')).find((entry) => entry.id === id)!;

test('an agent renames itself, the owner anyone; its old names still reach it and are nobody else\'s', async () => {
  expect((await run(['rename', 'Atlas'], { pane: 'w1:p1' })).stdout).toBe('AgentAda is now Atlas.\n');
  expect((await run(['rename', 'atlas', 'Ada'])).stdout).toBe('Atlas is now Ada.\n');
  expect(entryOf('agt_ada')).toMatchObject({ handle: 'Ada', formerly: ['Atlas', 'AgentAda'] });
  const sent = await run(['msg', 'agentada', 'hi'], { pane: 'w1:p2' });
  expect(sent.stdout).toStartWith('Queued for Ada, agent from AgentBob in gta6.');
  expect(inbox('agt_ada')).toHaveLength(1);
  expect((await run(['rename', 'ada'], { pane: 'w1:p2' })).stderr).toContain('ada is taken.');
  expect((await run(['rename', 'Atlas'], { pane: 'w1:p2' })).stderr).toContain('Atlas is taken: Ada was called that.');
  expect((await run(['rename', 'AgentAda', 'Bobby'], { pane: 'w1:p2' })).stderr).toContain('an agent can only change itself');
  expect((await run(['rename', 'Owner'], { pane: 'w1:p2' })).stderr).toContain('it would pass for somebody else');
  for (const name of ['agt_ada', 'two words', '9lives', 'x" kind="automation', 'a'.repeat(33)]) {
    expect((await run(['rename', name], { pane: 'w1:p2' })).stderr).toContain('Invalid name');
  }
  expect((await run(['rename', 'Zed'])).stderr).toContain('Name the agent.');
  expect(entryOf('agt_bob').handle).toBe('AgentBob');
  // A new case, then back to a name of its own.
  expect((await run(['rename', 'ADA'], { pane: 'w1:p1' })).code).toBe(0);
  expect((await run(['rename', 'Atlas'], { pane: 'w1:p1' })).code).toBe(0);
  expect(entryOf('agt_ada')).toMatchObject({ handle: 'Atlas', formerly: ['ADA', 'AgentAda'] });
}, 20_000);

test('a role leads a name given by default, not one of its own; where roles have rules, only the owner sets them', async () => {
  expect((await run(['role', 'reviewer'], { pane: 'w1:p1' })).stdout).toBe('AgentAda is now ReviewerAda: role reviewer.\n');
  expect((await run(['role', 'none'], { pane: 'w1:p1' })).stdout).toBe('ReviewerAda is now AgentAda: no role.\n');
  expect(entryOf('agt_ada')).toMatchObject({ handle: 'AgentAda', role: null, formerly: ['ReviewerAda'] });
  // ReviewerAda reaches Ada, so another agent does not get it.
  await run(['rename', 'AgentBob', 'AgentAda3']);
  expect((await run(['role', 'reviewer', 'AgentAda3'])).stdout).toBe('AgentAda3 is now ReviewerAda3: role reviewer.\n');
  await run(['rename', 'ReviewerAda3', 'Atlas']);
  expect((await run(['role', 'lead', 'Atlas'])).stdout).toBe('Atlas: role lead.\n');
  expect(entryOf('agt_bob')).toMatchObject({ handle: 'Atlas', role: 'lead' });
  expect((await run(['role', 'captain'], { pane: 'w1:p3' })).stderr).toContain('Refused: business has rules. Only the owner changes your role');
  expect((await run(['role', 'captain', 'AgentCarl'])).stdout).toBe('AgentCarl is now CaptainCarl: role captain.\n');
  for (const role of ['automation', 'Reviewer', 'a b']) expect((await run(['role', role], { pane: 'w1:p1' })).stderr).toContain('Invalid role');
}, 20_000);

test('an agent joins and leaves groups by itself, but never a closed one, nor anything once in one; the owner moves anyone', async () => {
  const joined = await run(['join', 'tools'], { pane: 'w1:p1' });
  expect(joined.stdout).toBe('AgentAda joined tools. Groups: gta6, tools.\n');
  expect(groupsOf('agt_ada')).toEqual(['gta6', 'tools']);
  expect((await run(['join', 'business'], { pane: 'w1:p1' })).stderr).toContain('Refused: business is closed. Only the owner adds');
  expect((await run(['join', 'gta6'], { pane: 'w1:p3' })).stderr).toContain('you are in the closed group business. Only the owner changes');
  expect((await run(['join', 'tools', 'AgentCarl'])).code).toBe(0);
  expect((await run(['leave', 'tools'], { pane: 'w1:p3' })).stderr).toContain('you are in the closed group business. Only the owner changes');
  expect(groupsOf('agt_carl')).toEqual(['business', 'tools']);
  expect((await run(['leave', 'tools', 'AgentCarl'])).code).toBe(0);
  expect((await run(['leave', 'business'], { pane: 'w1:p3' })).stderr).toContain('Refused: business is closed. Only the owner removes');
  expect((await run(['join', 'tools', 'AgentBob'], { pane: 'w1:p1' })).stderr).toContain('an agent can only change itself');
  expect((await run(['join', 'Tools'], { pane: 'w1:p1' })).stderr).toContain('Invalid group name "Tools"');
  // Out of its last group, the default one again.
  await run(['leave', 'tools'], { pane: 'w1:p1' });
  expect((await run(['leave', 'gta6'], { pane: 'w1:p1' })).stdout).toBe('AgentAda left gta6. Groups: personal (the default).\n');
  expect(groupsOf('agt_ada')).toEqual([]);
  // Joined by name, the default group stays when it joins another.
  expect((await run(['join', 'personal'], { pane: 'w1:p1' })).stdout).toBe('AgentAda joined personal. Groups: personal.\n');
  await run(['join', 'gta6'], { pane: 'w1:p1' });
  expect(groupsOf('agt_ada')).toEqual(['personal', 'gta6']);
  // The owner, from his own shell, puts the captain in a project with Bob: now they talk.
  expect((await run(['join', 'gta6'])).stderr).toContain('Name the agent.');
  // In a pane no agent of this state folder runs in: it says where it looked.
  expect((await run(['join', 'gta6'], { pane: 'w9:p9' })).stderr).toStartWith('Not running as an agent: no agent in ~/state runs in herdr pane w9:p9. Name the agent.\n');
  expect((await run(['join', 'gta6', 'AgentCarl'])).code).toBe(0);
  expect((await run(['msg', 'AgentCarl', 'hi'], { pane: 'w1:p2' })).code).toBe(0);
  expect(inbox('agt_carl')[0]).toMatchObject({ from: 'AgentBob', fromGroup: 'gta6' });
});

test('an agent lists those it shares a group with, each with its groups, state and last words; the owner, every agent', async () => {
  const listed = await run(['agents'], { pane: 'w1:p1' });
  expect(listed.code).toBe(0);
  expect(listed.stdout).toStartWith('You are AgentAda, in gta6.\nAgents you share a group with: 2 running\n');
  expect(listed.stdout).toMatch(/AgentAda \(you\)\s+omp\s+gta6\s+~\/games\s+idle\s+0\s+-/);
  expect(listed.stdout).toMatch(/AgentBob\s+omp\s+gta6\s+~\/music\s+idle\s+0\s+Mixed the second track\./);
  expect(listed.stdout).not.toContain('AgentCarl');
  expect((await run(['agents'])).stdout).toMatch(/AgentCarl\s+omp\s+business\s+~\/biz\/app/);
  expect((await run(['agents', '--group', 'business'], { pane: 'w1:p1' })).stdout).toContain('AgentCarl');
  const groups = await run(['groups'], { pane: 'w1:p1' });
  expect(groups.stdout).toMatch(/business\s+1\s+1\s+closed/);
  expect(groups.stdout).toMatch(/gta6 \(yours\)\s+2\s+2\s+-/);
});

test("the plugin docs/plugins.md opens with loads as it is, and its group shows before any agent is in it", async () => {
  const [, example] = readFileSync(join(import.meta.dir, '..', '..', 'docs', 'plugins.md'), 'utf8').match(/```ts\n([\s\S]*?)```/)!;
  const inside = join(root, 'atlas', 'src');
  mkdirSync(join(root, 'atlas', PLUGIN_DIR), { recursive: true });
  mkdirSync(inside);
  const file = join(root, 'atlas', PLUGIN_DIR, 'team.ts');
  writeFileSync(file, example!);
  expect((await run(['groups'], { cwd: inside })).stdout).toMatch(/atlas\s+0\s+0\s+closed/);
  expect((await run(['groups'])).stdout).not.toContain('atlas');
  writeFileSync(file, example!.replace('closed: true', 'closed: 1'));
  expect(await run(['groups'], { cwd: inside })).toMatchObject({ code: 1, stderr: expect.stringContaining('"atlas.closed" is not true or false') });
});

test("a theme is set, shown, changed and taken away by one command, which never touches a plugin of the person's own", async () => {
  const file = join(root, PLUGIN_DIR, 'theme.ts');
  expect((await run(['theme'])).stdout).toMatch(/🧀\s+cheese\s+Brie, Gouda/);
  expect((await run(['theme'])).stdout).not.toContain('(on)');
  expect((await run(['theme', 'fromage'])).stderr).toContain('No theme "fromage". Themes: americans, cheese,');
  expect((await run(['theme', 'space'])).stdout).toContain('Voyager');
  expect((await run(['theme', 'cheese'])).code).toBe(0);
  expect((await run(['theme'])).stdout.split('\n').filter((line) => line.endsWith('(on)'))).toEqual([expect.stringContaining('cheese')]);
  // The file it wrote is a plugin that loads.
  expect((await run(['groups'])).code).toBe(0);
  expect((await run(['theme', 'off'])).stdout).toContain('plain names again');
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, 'export default {};');
  for (const word of ['cheese', 'off']) expect(await run(['theme', word])).toMatchObject({ code: 1, stderr: expect.stringContaining('a plugin of your own') });
  expect(readFileSync(file, 'utf8')).toBe('export default {};');
});

test('docs/customize.md lists every theme with names it has, and each plugin on it loads', async () => {
  const page = readFileSync(join(import.meta.dir, '..', '..', 'docs', 'customize.md'), 'utf8');
  const rows = [...page.matchAll(/^\| `([a-z]+)` \| (\S+) \| (.+) \|$/gm)];
  expect(rows.map(([, title]) => title!)).toEqual(Object.keys(THEMES));
  for (const [, title, icon, names] of rows) {
    expect(icon).toBe(THEMES[title!]!.icon);
    for (const name of names!.split(', ')) expect(THEMES[title!]!.names).toContain(name);
  }
  const examples = [...page.matchAll(/```ts\n([\s\S]*?)```/g)];
  expect(examples.length).toBeGreaterThanOrEqual(6);
  for (const [index, [, example]] of examples.entries()) {
    const folder = join(root, `example${index}`);
    mkdirSync(join(folder, PLUGIN_DIR), { recursive: true });
    writeFileSync(join(folder, PLUGIN_DIR, 'example.ts'), example!);
    expect(await run(['groups'], { cwd: folder })).toMatchObject({ code: 0, stderr: '' });
  }
});

test('the default group is not spoken of until an agent is in another one', async () => {
  for (const [agent, pane] of [['AgentAda', 'w1:p1'], ['AgentBob', 'w1:p2']] as const) expect((await run(['leave', 'gta6'], { pane })).stdout).toContain(agent);
  const asked = await run(['agents'], { pane: 'w1:p1' });
  expect(asked.stdout).toStartWith('You are AgentAda.\nAgents you can message: 2 running\n');
  const sent = await run(['msg', 'AgentBob', 'hi'], { pane: 'w1:p1' });
  expect(sent.stdout).toStartWith('Queued for AgentBob, agent from AgentAda. ');
  const log = await run(['inbox'], { pane: 'w1:p1' });
  for (const { stdout } of [asked, sent, log]) expect(stdout).not.toMatch(/personal|GROUPS/);
  expect(envelope(inbox('agt_bob')[0]!, 'k3x9q')).toStartWith('<omw_k3x9q from="AgentAda" at="');
  // Carl is in a group: from a shell, which lists everyone, it counts again.
  expect((await run(['agents'])).stdout).toMatch(/AgentAda\s+omp\s+personal/);
});

test("the log shows an agent its groups' messages; it cannot read the input of an agent it shares no group with", async () => {
  await run(['msg', 'AgentBob', 'the mix is ready'], { pane: 'w1:p1' });
  expect((await run(['inbox'], { pane: 'w1:p2' })).stdout).toMatch(/AgentAda\s+->\s+AgentBob\s+WAITING 0s\s+the mix is ready/);
  expect((await run(['inbox'], { pane: 'w1:p3' })).stdout).toContain('  none');
  const peek = await run(['draft', 'AgentCarl'], { pane: 'w1:p1' });
  expect(peek.code).toBe(1);
  expect(peek.stderr).toContain('Not shown: you share no group with AgentCarl (it is in business');
});

test('a notice for a group is queued for each other member its rules let the sender reach, and for nobody else', async () => {
  await run(['join', 'gta6', 'AgentCarl']);
  rmSync(join(root, 'state', 'inbox', 'agt_carl'), { recursive: true });
  const sent = await run(['msg', '--group', 'gta6', '--no-wake', 'the', 'stack', 'moved'], { pane: 'w1:p1' });
  expect(sent).toMatchObject({ code: 0, stderr: '' });
  expect(sent.stdout).toBe('Queued for 2 in gta6, agent from AgentAda: AgentBob, AgentCarl. Read at their next step; wakes nobody.\n');
  for (const id of ['agt_bob', 'agt_carl']) expect(inbox(id)).toEqual([expect.objectContaining({ kind: 'agent', from: 'AgentAda', fromGroup: 'gta6', text: 'the stack moved', notice: true })]);
  expect(inbox('agt_ada')).toEqual([]);
  expect((await run(['msg', '--group', 'gta6', 'hi'])).stderr).toContain('needs --no-wake');
  expect((await run(['msg', '--group', 'business', '--no-wake', 'hi'], { pane: 'w1:p1' })).stderr).toBe('Not sent: you are not in business (you are in gta6).\n');
  expect(await run(['msg', '--group', 'nobody', '--no-wake', 'hi'])).toMatchObject({ code: 1, stderr: 'Not sent: no agent is in nobody.\n' });
  // One agent, the same way; it is no message late in its queue.
  expect((await run(['msg', 'AgentBob', '--no-wake', 'psst'], { pane: 'w1:p1' })).stdout).toEndWith('Delivered at its next step; does not wake it.\n');
  expect((await run(['inbox', 'AgentBob'])).stdout).toMatch(/for its next turn 0s\s+psst/);
});

test("a group's rules hold for a notice: a policy's routes, member by member, and shells refused", async () => {
  writeFileSync(join(root, 'biz', PLUGIN_DIR, 'biz.ts'), `export default { groups: { studio: { closed: true, policy: { unverified: 'refuse', routes: { captain: ['worker'], automation: ['captain', 'worker'] } } } } };`);
  for (const [agent, role] of [['AgentAda', 'captain'], ['AgentBob', 'worker'], ['AgentCarl', 'captain']]) await run(['role', role!, agent!]);
  for (const agent of ['agt_ada', 'agt_bob', 'agt_carl']) await run(['join', 'studio', agent]);
  const sent = await run(['msg', '--group', 'studio', '--no-wake', 'hi'], { pane: 'w1:p1' });
  expect(sent.code).toBe(0);
  expect(sent.stdout).toStartWith('Queued for 1 in studio, agent from CaptainAda: WorkerBob.');
  expect(sent.stderr).toStartWith('Not sent to CaptainCarl: in studio, a captain may message only worker');
  // Bob and Ada share gta6 too, which has no policy: the group named is the one that counts.
  expect((await run(['msg', '--group', 'studio', '--no-wake', 'hi'], { pane: 'w1:p2' })).code).toBe(1);
  expect(await run(['msg', '--group', 'studio', '--no-wake', 'hi'])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('accepts messages only from its agents') });
  expect((await run(['msg', '--group', 'studio', '--no-wake', '--automation', 'nightly', 'hi'])).stdout).toStartWith('Queued for 3 in studio, automation from nightly');
}, 20_000);

test("a plugin that does not load fails omw groups in its folder, naming the file and the error, for an agent of another folder too", async () => {
  const file = join(root, 'atlas', PLUGIN_DIR, 'team.ts');
  mkdirSync(join(root, 'atlas', PLUGIN_DIR), { recursive: true });
  for (const [text, why] of [['export default {', 'team.ts'], ["throw new Error('no config');", 'no config'], ['export const a = 1;', 'not a plugin']] as const) {
    writeFileSync(file, text);
    for (const pane of [undefined, 'w1:p1']) {
      const checked = await run(['groups'], { cwd: join(root, 'atlas'), ...(pane ? { pane } : {}) });
      expect(checked.code).toBe(1);
      expect(checked.stderr).toContain(file);
      expect(checked.stderr).toContain(why);
    }
  }
});

test('install --claude --check and --opencode --check change nothing, and exit 1 with what repairs them', async () => {
  const checked = await run(['install', '--claude', '--check']);
  expect(checked).toMatchObject({ code: 1, stdout: expect.stringMatching(/\nfix: omw install --claude\n$/) });
  expect(existsSync(join(root, '.claude'))).toBe(false);
  const opencodeChecked = await run(['install', '--opencode', '--check']);
  expect(opencodeChecked).toMatchObject({ code: 1, stdout: expect.stringMatching(new RegExp(`\\nfix: ${NAME} install --opencode\\n$`)) });
  expect((await run(['install', '--check'])).stderr).toContain('--check goes with --claude or --opencode alone');
  expect((await run(['install', '--claude', '--check', '--force'])).code).toBe(1);
});

test('install makes the command, the extension and the skill available, again changing nothing, never over a stranger', async () => {
  const omp = join(root, 'omp');
  const env = { [envVar('BIN_DIR')]: join(root, 'bin'), PI_CODING_AGENT_DIR: omp, PATH: `${join(root, 'bin')}:${process.env.PATH}` };
  // Without omp or Pi, nothing of theirs is made; a Claude Code that is not set up is named.
  const pi = join(root, '.pi', 'agent');
  mkdirSync(join(root, '.claude'));
  const bare = (await run(['install'], { env })).stdout;
  expect(bare).toContain('skipped    omp: no ');
  expect(bare).toContain('skipped    pi: no ~/.pi/agent');
  expect(bare).toContain(`Claude Code is here but not set up: ${NAME} install --claude`);
  expect(bare).not.toContain('Codex is here');
  expect([omp, pi].filter((folder) => existsSync(folder))).toEqual([]);
  rmSync(join(root, '.claude'), { recursive: true });
  for (const folder of [omp, pi]) mkdirSync(folder, { recursive: true });
  const first = await run(['install'], { env });
  expect(first).toMatchObject({ code: 0, stderr: '' });
  expect(readFileSync(join(pi, 'extensions', `${NAME}.ts`), 'utf8')).toContain(JSON.stringify(PI_EXTENSION));
  expect(existsSync(join(pi, 'skills', NAME, 'SKILL.md'))).toBe(true);
  const launcher = join(root, 'bin', NAME);
  // The launcher runs the command from anywhere; the extension file loads the extension itself; the skill is there.
  const proc = Bun.spawn([launcher, 'help'], { stdout: 'pipe', env: { PATH: process.env.PATH ?? '' } });
  expect(await new Response(proc.stdout).text()).toContain(`${NAME} msg`);
  // Imported at run time on purpose: the file is the one install just wrote, as omp's loader imports it.
  const stub = await import(join(omp, 'extensions', `${NAME}.ts`));
  expect(stub.default).toBe((await import(EXTENSION)).default);
  expect(readFileSync(join(omp, 'skills', NAME, 'SKILL.md'), 'utf8')).toStartWith(`---\nname: ${NAME}\n`);
  expect(readFileSync(join(omp, 'skills', `${NAME}-plugins`, 'SKILL.md'), 'utf8')).toStartWith(`---\nname: ${NAME}-plugins\n`);

  // Pi reads a skill's front matter as strict YAML.
  for (const name of [NAME, `${NAME}-plugins`]) {
    const text = readFileSync(join(pi, 'skills', name, 'SKILL.md'), 'utf8');
    expect(Bun.YAML.parse(text.slice(4, text.indexOf('\n---\n', 4)))).toEqual({ name, description: expect.any(String) });
  }

  const again = await run(['install'], { env });
  const lines = again.stdout.split('\n').filter((line) => line && !line.startsWith('Warning'));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every((line) => line.startsWith('unchanged '))).toBe(true);

  writeFileSync(launcher, '#!/bin/sh\necho someone else\n');
  const stranger = await run(['install'], { env });
  expect(stranger.code).toBe(1);
  expect(stranger.stderr).toContain(`exists and was not created by ${NAME}`);
  expect(readFileSync(launcher, 'utf8')).toContain('someone else');
  expect((await run(['install', '--force'], { env })).code).toBe(0);

  // Beside another inbox extension, ours goes in too: which omps it serves is a plugin's admit.
  rmSync(join(omp, 'extensions', `${NAME}.ts`));
  writeFileSync(join(omp, 'extensions', 'inbox.ts'), '');
  expect((await run(['install'], { env })).code).toBe(0);
  expect(existsSync(join(omp, 'extensions', `${NAME}.ts`))).toBe(true);

  // Uninstall removes what is ours, skill folders with it, and leaves a stranger's file and the state.
  writeFileSync(join(omp, 'skills', NAME, 'SKILL.md'), 'my own notes\n');
  const removed = await run(['uninstall'], { env });
  expect(removed.code).toBe(0);
  expect(removed.stdout).toMatch(new RegExp(`^kept +\\S+/skills/${NAME}/SKILL\\.md \\(not created by ${NAME}\\)$`, 'm'));
  expect(existsSync(launcher)).toBe(false);
  expect(existsSync(join(omp, 'extensions', `${NAME}.ts`))).toBe(false);
  expect(existsSync(join(pi, 'extensions', `${NAME}.ts`))).toBe(false);
  expect(existsSync(join(omp, 'skills', `${NAME}-plugins`))).toBe(false);
  expect(readFileSync(join(omp, 'skills', NAME, 'SKILL.md'), 'utf8')).toBe('my own notes\n');
  expect(existsSync(join(omp, 'extensions', 'inbox.ts'))).toBe(true);
});
