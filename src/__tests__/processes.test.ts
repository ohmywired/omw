import { expect, test } from 'bun:test';
import { inHerdrPane, parseWindowsProcesses, runsWithin, type ProcessLookup } from '../lib/processes.ts';

/**
 * A machine: herdr (10) runs a pane whose shell (20) and omp (30) have its terminal, pts/1; that omp's bash tool (40),
 * with no terminal, runs omw (50) and opened konsole (60), whose omp (70) has a terminal of its own, pts/2, and runs
 * omw (80) from its bash tool (75). The pane's omp also runs a bash tool in a pty of its own (45, pts/9), which runs
 * omw (55). Another omp (90) runs in a konsole (95) started from the desktop, outside herdr.
 */
const ROWS: Record<number, [parent: number, terminal: string, name: string]> = {
  1: [0, '', 'systemd'],
  10: [1, '', 'herdr'],
  20: [10, 'pts/1', 'fish'],
  30: [20, 'pts/1', 'omp'],
  40: [30, '', 'bash'],
  45: [30, 'pts/9', 'bash'],
  55: [45, 'pts/9', 'omw'],
  50: [40, '', 'omw'],
  60: [40, '', 'konsole'],
  70: [60, 'pts/2', 'omp'],
  75: [70, '', 'bash'],
  80: [75, '', 'omw'],
  95: [1, '', 'konsole'],
  90: [95, 'pts/3', 'omp'],
  // A Pi the pane's omp started from its bash tool, and the omw it runs.
  41: [40, '', 'pi'],
  42: [41, '', 'omw'],
};
const lookup: ProcessLookup = (pid) => {
  const row = ROWS[pid];
  return row ? { parent: row[0], terminal: row[1], name: row[2] } : null;
};

test("only the pane's own omp is in a herdr pane: not one opened from it in another terminal, nor one outside herdr", () => {
  expect(inHerdrPane(30, lookup)).toBe(true);
  expect(inHerdrPane(70, lookup)).toBe(false);
  expect(inHerdrPane(90, lookup)).toBe(false);
  expect(inHerdrPane(404, lookup)).toBe(false);
});

test("a command runs within the pane's omp from its own shell, never from an omp opened from that shell elsewhere", () => {
  expect(runsWithin(30, 50, lookup)).toBe(true);
  // A bash tool run in a pty of its own is still the agent's.
  expect(runsWithin(30, 55, lookup)).toBe(true);
  expect(runsWithin(30, 30, lookup)).toBe(true);
  expect(runsWithin(30, 80, lookup)).toBe(false);
  expect(runsWithin(30, 42, lookup)).toBe(false);
  expect(runsWithin(41, 42, lookup)).toBe(true);
  expect(runsWithin(70, 80, lookup)).toBe(true);
  expect(runsWithin(30, 90, lookup)).toBe(false);
  expect(runsWithin(404, 50, lookup)).toBe(false);
});

test("on Windows, PowerShell's process list is read by pid, .exe dropped; below herdr is in a pane, terminals unknown", () => {
  const listed = parseWindowsProcesses('4 0 System\r\n10 1 herdr.exe\r\n20 10 pwsh.exe\r\n30 20 omp.exe\r\n40 30 Code Helper.EXE\r\nnoise\r\n');
  expect(listed.get(30)).toEqual({ parent: 20, terminal: '', name: 'omp' });
  expect(listed.get(40)?.name).toBe('Code Helper');
  expect(listed.has(5)).toBe(false);
  const windows: ProcessLookup = (pid) => listed.get(pid) ?? null;
  expect(inHerdrPane(30, windows, 'win32')).toBe(true);
  expect(inHerdrPane(30, windows, 'linux')).toBe(false);
  expect(inHerdrPane(4, windows, 'win32')).toBe(false);
  expect(runsWithin(30, 40, windows)).toBe(true);
});

test('this process, read from the system, runs within itself and within its parent', () => {
  expect(runsWithin(process.pid)).toBe(true);
  expect(runsWithin(process.ppid)).toBe(true);
});

test('runsWithin stops at a nested harness process even when its Unix binary ends in .exe (opencode.exe)', () => {
  const tree = new Map([
    [10, { parent: 1, terminal: 'ttys001', name: 'herdr' }],
    [20, { parent: 10, terminal: 'ttys001', name: 'omp' }],
    [30, { parent: 20, terminal: 'ttys001', name: 'opencode.exe' }],
    [40, { parent: 30, terminal: 'ttys001', name: 'zsh' }],
  ]);
  const lookup: ProcessLookup = (pid) => tree.get(pid) ?? null;
  expect(runsWithin(20, 40, lookup)).toBe(false);
  expect(runsWithin(30, 40, lookup)).toBe(true);
});
