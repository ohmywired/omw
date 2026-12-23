import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lastWords } from '../lib/conversation.ts';
import { shortId } from '../lib/ids.ts';
import { claimAgent, curatedNames, editRegistry, HandlePool, prefixOf, readRegistry, rename, setRole } from '../lib/registry.ts';
import {
  delivered,
  markDelivered,
  presenceOf,
  queueAutomation,
  queued,
  queuedCount,
  queueMessage,
  spoolDir,
  waitingLine,
  withdraw,
  writePresence,
  type Sender,
} from '../lib/spool.ts';
import { scratchDir } from './scratch.ts';

let root: string;
beforeEach(() => (root = scratchDir('store')));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ME = 'agt_ada';
const SHELL: Sender = { kind: 'unverified', from: 'shell (~)', fromId: null, fromGroup: 'personal' };
const LIB = join(import.meta.dir, '..', 'lib');

test('two writers at once: a reader never finds half a message, and every one arrives whole', async () => {
  const size = 200_000;
  const writer = (from: string) =>
    Bun.spawn(
      [
        'bun',
        '-e',
        `import { queueMessage } from ${JSON.stringify(join(LIB, 'spool.ts'))};
         for (let i = 0; i < 40; i++) queueMessage('${ME}', { kind: 'unverified', from: '${from}', fromId: null, fromGroup: null }, 'x'.repeat(${size}), ${JSON.stringify(root)});`,
      ],
      { stdout: 'ignore', stderr: 'inherit' },
    );
  const done = Promise.all([writer('a'), writer('b')].map((proc) => proc.exited));
  let finished = false;
  void done.then(() => (finished = true));
  const queue = join(spoolDir(ME, root), 'queue');
  let reads = 0;
  while (!finished) {
    if (existsSync(queue)) {
      for (const name of readdirSync(queue).filter((entry) => entry.endsWith('.json') && !entry.startsWith('.'))) {
        try {
          expect(JSON.parse(readFileSync(join(queue, name), 'utf8')).text.length).toBe(size);
          reads++;
        } catch (error) {
          // Moved away between listing and reading is fine; half a file is not.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
    await Bun.sleep(1);
  }
  expect(await done).toEqual([0, 0]);
  expect(reads).toBeGreaterThan(0);
  expect(queued(ME, root).length).toBe(80);
}, 30_000);

test('the queue is in time order, and delivery moves a message to delivered without deleting it, once', () => {
  queueMessage(ME, SHELL, 'second', root, new Date('2026-12-19T10:00:02Z'));
  queueMessage(ME, SHELL, 'first', root, new Date('2026-12-19T10:00:01Z'));
  queueMessage(ME, SHELL, 'third', root, new Date('2026-12-19T10:00:02Z'));
  expect(queued(ME, root).map((message) => message.text)).toEqual(['first', 'second', 'third']);
  const first = queued(ME, root)[0]!;
  expect(markDelivered(ME, first.id, root)).toBe(true);
  expect(markDelivered(ME, first.id, root)).toBe(false);
  expect(queued(ME, root).map((message) => message.text)).toEqual(['second', 'third']);
  expect(delivered(ME, root)).toEqual([first]);
});

test('a message withdrawn while it waits never goes in; one already taken stays taken', () => {
  const taken = queueMessage(ME, SHELL, 'taken', root);
  const waiting = queueMessage(ME, SHELL, 'waiting', root);
  markDelivered(ME, taken.id, root);
  expect(withdraw(ME, taken.id, root)).toBe(false);
  expect(withdraw(ME, waiting.id, root)).toBe(true);
  expect(withdraw(ME, waiting.id, root)).toBe(false);
  expect(queued(ME, root)).toEqual([]);
  expect(delivered(ME, root)).toEqual([taken]);
});

test('the waiting line counts and names right', () => {
  expect(waitingLine([{ from: 'AgentGeorge' }])).toBe(
    '1 message from AgentGeorge waiting: send or clear your input to let it in (or leave it untouched for 10 minutes).',
  );
  expect(waitingLine([{ from: 'a' }, { from: 'b' }, { from: 'c' }, { from: 'a' }])).toStartWith('4 messages from a, b and c waiting: ');
});

test('omps starting at once in two processes each get a handle of their own, never one given before', async () => {
  const registry = join(root, 'agents.json');
  const minter = (pane: string) =>
    Bun.spawn(
      [
        'bun',
        '-e',
        `import { claimAgent } from ${JSON.stringify(join(LIB, 'registry.ts'))};
         for (let i = 0; i < 25; i++) await claimAgent({ folder: '/f', pane: '${pane}' + i, session: 's', harness: 'omp' }, () => true, ${JSON.stringify(registry)});`,
      ],
      { stdout: 'ignore', stderr: 'inherit' },
    );
  expect(await Promise.all([minter('a'), minter('b'), minter('c')].map((proc) => proc.exited))).toEqual([0, 0, 0]);
  const entries = readRegistry(registry);
  expect(entries.length).toBe(75);
  expect(new Set(entries.map((entry) => entry.handle.toLowerCase())).size).toBe(75);
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(75);
  expect(entries.every((entry) => /^Agent[A-Z][A-Za-z]+$/.test(entry.handle))).toBe(true);
});

test("handles come from the names and the prefix's easter eggs, then a second round, never twice", () => {
  expect(prefixOf(null)).toBe('Agent');
  expect(prefixOf('worker')).toBe('Worker');
  expect(prefixOf('game-designer')).toBe('GameDesigner');
  const pool = new HandlePool('Agent', ['AGENTann'], ['Ann', 'Bob']);
  expect(pool.next()).toBe('AgentBob');
  expect([pool.next(), pool.next()].sort()).toEqual(['AgentAnn2', 'AgentBob2']);
  expect(curatedNames().length).toBeGreaterThan(1000);
});

test('short IDs are lower-case Crockford base32, drawn again while taken', () => {
  for (let i = 0; i < 200; i++) expect(shortId(6)).toMatch(/^[0-9a-hjkmnp-tv-z]{6}$/);
  let draws = 0;
  const seen: string[] = [];
  const id = shortId(5, (candidate) => (seen.push(candidate), ++draws < 4));
  expect(draws).toBe(4);
  expect(id).toBe(seen[3]!);
});

test('a routine queues a message for a plugin, named plainly, or not at all, whichever way it is queued', () => {
  const message = queueAutomation('agt_x', 'compaction routine', 'compact', { compact: '/h.md' }, 'team', root);
  expect(message).toMatchObject({ kind: 'automation', from: 'compaction routine', fromId: null, fromGroup: null, plugin: 'team', data: { compact: '/h.md' } });
  expect(queued('agt_x', root)).toEqual([message]);
  expect(() => queueAutomation('agt_x', 'r', 't', undefined, 'team_x', root)).toThrow('Invalid plugin name "team_x"');
  expect(() => queueMessage('agt_x', { ...SHELL, plugin: 'x><omw_y' }, 't', root)).toThrow('Invalid plugin name');
  expect(queuedCount('agt_x', root)).toBe(1);
  expect(queuedCount('agt_nobody', root)).toBe(0);
});

test('a new agent never gets a name another has or had, and a role takes the next free one', async () => {
  const path = join(root, 'agents.json');
  const start = (names: string[]) => ({ folder: '/f', pane: null, session: null, harness: 'omp', mint: () => ({ names }) });
  const first = await claimAgent(start(['Neo']), () => true, path);
  await rename(first.id, 'Atlas', path);
  expect((await claimAgent(start(['Neo', 'atlas']), () => true, path)).handle).toMatch(/^(Neo|atlas)2$/);
  const [ada, other] = [await claimAgent(start(['AgentAda']), () => true, path), await claimAgent(start(['LeadAda']), () => true, path)];
  expect(await setRole(ada.id, 'lead', path)).toBe('LeadAda2');
  expect(readRegistry(path).find((entry) => entry.id === other.id)!.handle).toBe('LeadAda');
});

test('a registry that is not one stops every edit, and stays as it was', async () => {
  const path = join(root, 'agents.json');
  expect(readRegistry(path)).toEqual([]);
  writeFileSync(path, '{"agents": [{"id": "agt_ada"');
  expect(() => readRegistry(path)).toThrow(`Registry ${path} is not valid JSON`);
  expect(editRegistry((entries) => entries.push({} as never), path)).rejects.toThrow('is not valid JSON');
  writeFileSync(path, '{"agent": []}');
  expect(() => readRegistry(path)).toThrow('has no "agents" array');
  expect(readFileSync(path, 'utf8')).toBe('{"agent": []}');
});

test("a lock left empty by a run that ended before writing its pid is taken over; a fresh one is waited for", async () => {
  const path = join(root, 'agents.json');
  mkdirSync(root, { recursive: true });
  writeFileSync(`${path}.lock`, '');
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(`${path}.lock`, old, old);
  await editRegistry((entries) => entries.push({ id: 'agt_ada' } as never), path);
  expect(readRegistry(path)).toEqual([{ id: 'agt_ada' } as never]);
  expect(existsSync(`${path}.lock`)).toBe(false);
});

test('a presence whose pid the system gave to another process since is no presence', () => {
  if (process.platform !== 'linux') return;
  writePresence({ id: ME, pid: process.pid, started: '1', pane: 'w1:p1', socket: null, state: 'idle', at: '' }, root);
  expect(presenceOf(ME, root)).toBeNull();
  writePresence({ id: ME, pid: process.pid, pane: 'w1:p1', socket: null, state: 'idle', at: '' }, root);
  expect(presenceOf(ME, root)?.pid).toBe(process.pid);
});

test("what an agent last said: its last reply, even before a turn that said nothing, and a recap only when written since the last prompt", () => {
  const file = join(root, 'conversation.jsonl');
  const line = (record: unknown) => `${JSON.stringify(record)}\n`;
  const reply = (text: string) => line({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const prompt = line({ type: 'message', message: { role: 'user', content: 'go' } });
  const recap = (reply: string) => line({ type: 'model_usage', purpose: 'recap', completion: { reply } });
  writeFileSync(file, prompt + reply('old reply') + recap('old recap') + prompt + reply('the build is green') + line({ type: 'message', message: { role: 'toolResult' } }));
  expect(lastWords(file)).toEqual({ text: 'the build is green', recap: null });
  writeFileSync(file, prompt + reply('the build is green') + recap('Fixed the build; waiting on review.'), { flag: 'w' });
  expect(lastWords(file, undefined, 16)).toEqual({ text: 'the build is green', recap: 'Fixed the build; waiting on review.' });
  writeFileSync(file, prompt + reply('the build is green') + recap('Fixed the build.') + prompt + line({ type: 'message', message: { role: 'assistant', content: [] } }));
  expect(lastWords(file)).toEqual({ text: 'the build is green', recap: null });
  expect(lastWords(join(root, 'gone.jsonl'))).toEqual({ text: null, recap: null });
});
