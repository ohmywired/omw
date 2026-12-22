import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { envVar, NAME } from '../lib/name.ts';
import { homeDir, homeOfUser, stateDir } from '../lib/paths.ts';

const KEYS = ['HOME', 'XDG_STATE_HOME', envVar('HOME'), envVar('STATE_DIR')];
const saved = KEYS.map((key) => process.env[key]);
afterEach(() => {
  KEYS.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  });
});

test("an agent's shell that moved HOME and XDG_STATE_HOME for its own work still finds the machine's state", () => {
  delete process.env[envVar('STATE_DIR')];
  process.env[envVar('HOME')] = '/home/owner';
  process.env.HOME = '/scratch/test/home';
  process.env.XDG_STATE_HOME = '/scratch/test/state';
  expect(stateDir()).toBe(join('/home/owner', '.local', 'state', NAME));
});

/** The home folder as the system's directory service has it, asked another way than paths.ts asks. */
function directoryHome(uid: number): string | null {
  if (process.platform === 'linux') {
    const entry = spawnSync('getent', ['passwd', String(uid)], { encoding: 'utf8' }).stdout.trim().split(':');
    return entry[entry.length - 2] ?? null;
  }
  if (process.platform === 'darwin') {
    const user = spawnSync('id', ['-un', String(uid)], { encoding: 'utf8' }).stdout.trim();
    const out = spawnSync('dscl', ['.', '-read', `/Users/${user}`, 'NFSHomeDirectory'], { encoding: 'utf8' }).stdout;
    return /NFSHomeDirectory:\s*(\S.*)/.exec(out)?.[1]?.trim() ?? null;
  }
  return null;
}

test('the home folder comes from the user database, whatever HOME says', () => {
  const uid = process.getuid?.();
  const expected = uid === undefined ? null : directoryHome(uid);
  if (uid === undefined || expected === null) return;
  delete process.env[envVar('HOME')];
  process.env.HOME = '/scratch/test/home';
  expect(homeOfUser(uid)).toBe(expected);
  expect(homeDir()).toBe(expected);
  expect(() => homeOfUser(2_000_000_123)).toThrow(`No passwd home directory for uid 2000000123: set ${envVar('HOME')}`);
});
