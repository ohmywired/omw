import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_GROUP, fenced, memberOf, route, rulesFrom, type Route, type RulesOf } from '../lib/groups.ts';
import { NAME } from '../lib/name.ts';
import { loadPluginsFor, PLUGIN_DIR, pluginProblem, pluginsFor, type GroupRules, type Policy } from '../lib/plugins.ts';
import type { AgentEntry } from '../lib/registry.ts';
import type { Sender } from '../lib/spool.ts';
import { scratchDir } from './scratch.ts';

let root: string;
beforeEach(() => (root = scratchDir('groups')));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const BUSINESS: Policy = {
  unverified: 'refuse',
  routes: { captain: ['captain', 'worker', 'unregistered'], worker: ['captain', 'worker'], automation: ['captain', 'worker', 'unregistered'] },
};

/** Rules as a table gives them. */
function table(rules: Record<string, GroupRules>): RulesOf {
  return (group) => rules[group] ?? {};
}

const entry = (over: Partial<AgentEntry>): AgentEntry => ({
  id: 'agt_x', handle: 'AgentX', role: null, groups: [], folder: '/f', harness: 'omp', created: '', pane: null, session: null, ...over,
});
const from = (sender: AgentEntry): Sender => ({ kind: 'agent', from: sender.handle, fromId: sender.id, fromGroup: null });
const shell: Sender = { kind: 'unverified', from: 'shell (~)', fromId: null, fromGroup: null };
const routine: Sender = { kind: 'automation', from: 'nightly', fromId: null, fromGroup: null };
const refused = (result: Route) => ('refused' in result ? result.refused : null);

/** Writes a plugin into `folder`'s plugin folder. */
function plugin(folder: string, name: string, source: string) {
  mkdirSync(join(folder, PLUGIN_DIR), { recursive: true });
  writeFileSync(join(folder, PLUGIN_DIR, name), source);
}

test('an agent is in the groups it joined, else the default group', () => {
  expect(memberOf(entry({}))).toEqual([DEFAULT_GROUP]);
  expect(memberOf(entry({ groups: ['gta6', 'tools'] }))).toEqual(['gta6', 'tools']);
});

test('agents reach each other through a group they share, whatever their folders; a shell or a routine, any group that takes it', () => {
  const rules = table({ quiet: { unverified: 'refuse' } });
  const lara = entry({ id: 'agt_l', handle: 'AgentLara', groups: ['gta6'], folder: '/home/u/Games/GTA6' });
  const tools = entry({ id: 'agt_t', handle: 'AgentTools', groups: ['tools', 'gta6'], folder: '/home/u/Dev/gta-tools' });
  const george = entry({ id: 'agt_g', handle: 'AgentGeorge' });
  const ada = entry({ id: 'agt_a', handle: 'AgentAda' });
  expect(route(from(lara), lara, tools, rules)).toEqual({ via: 'gta6' });
  expect(route(from(george), george, ada, rules)).toEqual({ via: DEFAULT_GROUP });
  expect(refused(route(from(george), george, lara, rules))).toBe(
    `you share no group with AgentLara (it is in gta6; you are in ${DEFAULT_GROUP}). To reach it, join one of its groups (${NAME} join gta6).`,
  );
  expect(route(shell, undefined, lara, rules)).toEqual({ via: null });
  expect(route(routine, undefined, lara, rules)).toEqual({ via: null });
  expect(refused(route(shell, undefined, entry({ handle: 'AgentQuiet', groups: ['quiet'] }), rules))).toContain(
    'quiet accepts messages only from its agents',
  );
});

test('a closed group is fenced: reached only through a group the owner shares with it, then by its policy', () => {
  const rules = table({ business: { closed: true, policy: BUSINESS } });
  const hook = entry({ id: 'agt_h', handle: 'CaptainHook', role: 'captain', groups: ['business'] });
  const george = entry({ id: 'agt_g', handle: 'WorkerGeorge', role: 'worker', groups: ['business'] });
  const plain = entry({ id: 'agt_p', handle: 'AgentPlain', groups: ['business'] });
  const lara = entry({ id: 'agt_l', handle: 'AgentLara', groups: ['gta6'] });
  expect(fenced(['gta6', 'business'], rules)).toBe('business');
  expect(fenced(['gta6'], rules)).toBeUndefined();

  expect(refused(route(from(lara), lara, hook, rules))).toContain('business is closed: only the owner can add you to it.');
  expect(refused(route(from(hook), hook, lara, rules))).toContain('You are in the closed group business: only the owner can add you to another.');
  expect(route(from(hook), hook, george, rules)).toEqual({ via: 'business' });
  expect(route(from(hook), hook, plain, rules)).toEqual({ via: 'business' });
  expect(refused(route(from(george), george, plain, rules))).toBe(
    'in business, a worker may message only captain, worker, and AgentPlain is an agent with no role.',
  );
  expect(refused(route(from(plain), plain, hook, rules))).toContain('an agent with no role may message nobody, and CaptainHook is a captain');
  expect(refused(route(shell, undefined, hook, rules))).toContain('accepts messages only from its agents');
  expect(route(routine, undefined, hook, rules)).toEqual({ via: null });
  // The owner shares a project with the captain: Lara reaches it there, as that flat group lets her.
  expect(route(from(lara), lara, { ...hook, groups: ['business', 'gta6'] }, rules)).toEqual({ via: 'gta6' });
});

test("a group's rules come from the plugins of the caller's folder, else of its members' folders, the nearest first", () => {
  const work = join(root, 'work');
  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  plugin(work, 'biz.ts', `export default { groups: { business: { closed: true }, shared: { context: 'from work' } } };`);
  plugin(app, 'app.ts', `export default { groups: { shared: { context: 'from app' } } };`);
  // Folders above the test's (the home folder's plugins, say) come after.
  expect(pluginsFor(app).slice(0, 2).map(({ file }) => file)).toEqual([join(app, PLUGIN_DIR, 'app.ts'), join(work, PLUGIN_DIR, 'biz.ts')]);

  const hook = entry({ id: 'agt_h', handle: 'CaptainHook', groups: ['business', 'shared'], folder: app });
  // From a folder with no plugins: the members' plugins still close the group.
  const elsewhere = rulesFrom([hook], [join(root, 'games')]);
  expect(elsewhere('business')).toEqual({ closed: true });
  expect(elsewhere('shared')).toEqual({ context: 'from app' });
  expect(elsewhere('gta6')).toEqual({});
  expect(rulesFrom([hook], [work])('shared')).toEqual({ context: 'from work' });
});

test('plugins loaded with import, as the extension does, are the ones the command finds afterwards, loaded once', async () => {
  const folder = join(root, 'proj');
  plugin(folder, 'a.ts', `import { join } from 'node:path'; export default { status() { return join('a', 'b'); } };`);
  const loaded = await loadPluginsFor(folder);
  expect(loaded[0]!.file).toBe(join(folder, PLUGIN_DIR, 'a.ts'));
  expect(loaded[0]!.plugin.status!({} as AgentEntry)).toBe(join('a', 'b'));
  expect(pluginsFor(folder)[0]).toBe(loaded[0]!);
  const broken = join(root, 'broken-import');
  plugin(broken, 'bad.ts', 'export default 1;');
  expect(loadPluginsFor(broken)).rejects.toThrow(`Plugin ${join(broken, PLUGIN_DIR, 'bad.ts')}: `);
});

test('a plugin that is not one says what is wrong, rather than running half configured', () => {
  expect(pluginProblem(null)).toBe('its default export is not a plugin object');
  expect(pluginProblem({ admit: true })).toBe('"admit" is not a function');
  expect(pluginProblem({ groups: { a: { folders: ['/x'] } } })).toContain('the rules of "a" have "folders"');
  expect(pluginProblem({ groups: { a: { closed: 'yes' } } })).toBe('"a.closed" is not true or false');
  expect(pluginProblem({ groups: { a: { policy: { unverified: 'maybe', routes: {} } } } })).toContain('"a.policy" has "unverified"');
  expect(pluginProblem({ groups: { a: { policy: { unverified: 'refuse', routes: { captain: 'worker' } } } } })).toContain('"routes.captain"');
  expect(pluginProblem({ groups: { business: { closed: true, policy: BUSINESS } }, mint: () => undefined })).toBeNull();

  const broken = join(root, 'broken');
  plugin(broken, 'bad.ts', 'export default { groups: { a: { closed: 1 } } };');
  expect(() => pluginsFor(broken)).toThrow(`Plugin ${join(broken, PLUGIN_DIR, 'bad.ts')}: "a.closed" is not true or false.`);
});
