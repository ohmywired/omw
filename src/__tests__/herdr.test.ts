import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../../herdr-plugin.toml';
import { ROOT } from '../lib/paths.ts';
import { scratchDir } from './scratch.ts';

test('the herdr plugin has what herdr requires, and each action opens a popup it has', () => {
  for (const field of ['id', 'name', 'version', 'min_herdr_version']) expect(manifest[field]).toBeString();
  const popups = manifest.panes.map((pane: { id: string }) => pane.id);
  for (const { command } of [...manifest.build, ...manifest.panes, ...manifest.actions]) {
    expect(command[0]).toBe('bun');
    expect(existsSync(join(ROOT, command[1]))).toBe(true);
    if (command[2] === 'open') expect(popups).toContain(command[3]);
  }
});

test('its setup leaves an ohmywired that is installed elsewhere alone', () => {
  const home = scratchDir('herdr-plugin');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, process.platform === 'win32' ? 'omw.cmd' : 'omw'), '', { mode: 0o755 });
  const { stdout, exitCode } = Bun.spawnSync([process.execPath, join(ROOT, 'src', 'herdr', 'plugin.ts'), 'setup'], { env: { ...process.env, OMW_HOME: home, OMW_BIN_DIR: bin } });
  expect(exitCode).toBe(0);
  expect(stdout.toString()).toStartWith('ohmywired is already here');
  expect(existsSync(join(home, '.ohmywired'))).toBe(false);
  rmSync(home, { recursive: true, force: true });
});
