import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Submit } from '../lib/bridge.ts';
import { NAME, PRODUCT } from '../lib/name.ts';
import { stateDir } from '../lib/paths.ts';
import { agentKey, presenceOf, readJson, writeJsonAtomic } from '../lib/spool.ts';

/**
 * What the OpenCode server and TUI plugin parts share: the RPC contract between them, and the files under
 * `<state>/opencode/` that tie an OpenCode session ID to its herdr pane's agent and hold its last reply for `agents`.
 */

export const PLUGIN_ID = `${PRODUCT}.${NAME}`;

/** The OpenCode plugin RPC schema: one call method carrying typed requests and responses. */
export const CHANNEL = {
  id: PLUGIN_ID,
  methods: {
    call: {
      input: { type: 'object', additionalProperties: true },
      output: { type: 'object', additionalProperties: true },
    },
  },
  events: {},
} as const;

export type RpcRequest =
  | { action: 'open'; sessionID: string }
  | { action: 'instruct'; sessionID: string; agentId: string; panePid: number; instructions: string }
  | { action: 'close'; sessionID: string; panePid: number }
  | { action: 'submit'; sessionID: string; text: string; how: Submit }
  | { action: 'abort'; sessionID: string }
  | { action: 'compact'; sessionID: string; instructions?: string };

export type RpcResponse = { serverPid: number; working: boolean } | { ok: true };

/** Which herdr pane's OpenCode agent currently holds `sessionID`, and the instructions it was given. */
export interface SessionRecord {
  agentId: string;
  panePid: number;
  instructions: string;
}

export function opencodeStateDir(state = stateDir()): string {
  return join(state, 'opencode');
}

export function sessionRecordPath(sessionID: string, state = stateDir()): string {
  return join(opencodeStateDir(state), `${agentKey(sessionID)}.json`);
}

export function conversationPath(sessionID: string, state = stateDir()): string {
  return join(opencodeStateDir(state), `${agentKey(sessionID)}.jsonl`);
}

export function writeSessionRecord(sessionID: string, record: SessionRecord, state = stateDir()): void {
  mkdirSync(opencodeStateDir(state), { recursive: true, mode: 0o700 });
  writeJsonAtomic(sessionRecordPath(sessionID, state), record);
}

/** Reads `sessionID`'s record, checking `presence.json` so a closed or reused pid no longer owns the session. */
export function readSessionRecord(sessionID: string, state = stateDir(), root = join(state, 'inbox')): SessionRecord | null {
  const record = readJson<SessionRecord>(sessionRecordPath(sessionID, state));
  if (!record) return null;
  return presenceOf(record.agentId, root)?.pid === record.panePid ? record : null;
}

export function removeSessionRecord(sessionID: string, panePid: number, state = stateDir()): void {
  const path = sessionRecordPath(sessionID, state);
  if (readJson<SessionRecord>(path)?.panePid === panePid) rmSync(path, { force: true });
}

/** Writes the session's newest assistant reply as one JSONL line, in the shape `lastWords` reads. */
export function writeSay(file: string, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: trimmed } })}\n`);
  renameSync(temp, file);
}

/** Seeds the JSONL mirror once with `text` when the session had spoken before the inbox opened it. */
export function seedSay(file: string, text: string | null): void {
  if (text && !existsSync(file)) writeSay(file, text);
}

const CSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const SGR = /\x1b\[([0-9;]*)m/g;
const LEADING_STYLE = /^(?: |\x1b\[[0-9;?]*[A-Za-z])*/;

function isDim(styles: string): boolean {
  let dim = false;
  for (const [, raw] of styles.matchAll(SGR)) {
    const codes = (raw || '0').split(';');
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      // 38;2;r;g;b and 48;2;r;g;b carry `2` as the RGB color mode, not SGR dim.
      if (code === '38' || code === '48') {
        i += codes[i + 1] === '2' ? 4 : codes[i + 1] === '5' ? 2 : 0;
        continue;
      }
      if (code === '2') dim = true;
      else if (code === '0' || code === '22') dim = false;
    }
  }
  return dim;
}

/**
 * The text in OpenCode's composer box, read from its pane's screen when the TUI renderable is not reached directly:
 * the `┃` lines above the `╹▀` bottom border, without the metadata footer line right above `╹`. Returns `undefined`
 * when no composer box is visible on screen (such as while an overlay covers it), so waiting messages continue to wait.
 */
export function screenInputOf(screen: string): string | undefined {
  const lines = screen.split('\n');
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.replace(CSI, '').trimStart().startsWith('╹')) {
      bottom = i;
      break;
    }
  }
  if (bottom < 2) return undefined;
  const box: string[] = [];
  for (let i = bottom - 1; i >= 0; i--) {
    const line = lines[i]!;
    const bar = line.indexOf('┃');
    if (bar === -1 || line.slice(0, bar).replace(CSI, '').trim() !== '') break;
    box.unshift(line.slice(bar + 1));
  }
  // The last `┃` line before `╹` is OpenCode's agent and model footer (`Build · ...`).
  if (box.length < 2) return undefined;
  box.pop();
  const kept: string[] = [];
  for (const raw of box) {
    const leading = LEADING_STYLE.exec(raw)?.[0] ?? '';
    if (isDim(leading)) continue;
    kept.push(raw.replace(CSI, '').trim());
  }
  return kept.join('\n').trim();
}
