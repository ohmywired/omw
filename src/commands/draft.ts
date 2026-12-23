import { existsSync, rmSync } from 'node:fs';
import { callerOf } from '../lib/caller.ts';
import { parseOptions, type Command } from '../lib/command.ts';
import { route, rulesFrom } from '../lib/groups.ts';
import { HARNESSES } from '../lib/harness.ts';
import { NAME } from '../lib/name.ts';
import { findEntry, readRegistry } from '../lib/registry.ts';
import { draftPaths, inboxRoot, readDraft, readJson, requestDraft, type Draft, type DraftIn, type DraftRejected } from '../lib/spool.ts';

const USAGE = '<agent> [--set <text...>|-] [--base <version>] [--json]';

/** How long --set waits for the extension to take the change. */
const WAIT_MS = 3000;

/** Exit code of a change refused because the input moved on since its base version: the current draft is printed. */
export const CONFLICT = 3;

export interface DraftOptions {
  agent: string;
  /** The text to set; null to show the draft. */
  text: string | null;
  /** `--set -`: the text is stdin, its exact bytes (an argument list is capped at 128 KiB). */
  stdin: boolean;
  base: number | null;
  json: boolean;
}

/** The options, or what is wrong with them. */
export function parseDraftArgs(args: string[]): DraftOptions | string {
  const parsed = parseOptions(args, ['base'], ['set', 'json']);
  if (typeof parsed === 'string') return parsed;
  const setting = parsed.flags.has('set');
  if (parsed.rest.length === 0 || (!setting && parsed.rest.length > 1)) return `Usage: ${NAME} draft ${USAGE}`;
  const { base } = parsed.options;
  if (!setting && base !== undefined) return '--base goes with --set.';
  const version = base === undefined ? null : Number(base);
  if (version !== null && (!Number.isInteger(version) || version < 0)) return '--base takes the version the change is based on, a whole number.';
  const [agent, ...words] = parsed.rest as [string, ...string[]];
  return {
    agent,
    text: setting ? words.join(' ') : null,
    stdin: setting && words.length === 1 && words[0] === '-',
    base: version,
    json: parsed.flags.has('json'),
  };
}

/** How a change ended: set (the new draft), refused for a newer draft (the current one), or not taken at all. */
export type DraftOutcome = { set: Draft } | { conflict: Draft } | { failed: string };

/**
 * Asks the agent's extension for the change and waits for its answer. A base older than the draft now is a conflict
 * at once; the extension refuses one when someone typed since; a change not taken in time is withdrawn.
 */
export async function changeDraft(spool: string, text: string, base: number | null, root = inboxRoot(), waitMs = WAIT_MS): Promise<DraftOutcome> {
  const current = readDraft(spool, root);
  if (!current) return { failed: 'inbox extension has not run yet' };
  const from = base ?? current.version;
  if (from !== current.version) return { conflict: current };
  const request = requestDraft(spool, text, from, root);
  const paths = draftPaths(spool, root);
  for (let waited = 0; waited < waitMs; waited += 50) {
    await Bun.sleep(50);
    const refused = readJson<DraftRejected>(paths.rejected);
    if (refused?.id === request.id) return { conflict: readDraft(spool, root) ?? current };
    if (!existsSync(paths.draftIn) || readJson<DraftIn>(paths.draftIn)?.id !== request.id) {
      const now = readDraft(spool, root);
      if (now && now.version > from) return { set: now };
    }
  }
  // Not taken: withdrawn, so it cannot land later on top of what is typed by then.
  if (readJson<DraftIn>(paths.draftIn)?.id === request.id) rmSync(paths.draftIn, { force: true });
  return { failed: `inbox did not take it within ${waitMs / 1000} s (is it running?)` };
}

export const draft: Command = {
  name: 'draft',
  summary: "Shows an agent's unsent input, or replaces it if nobody typed since; never sends it",
  usage: USAGE,
  async run(args) {
    const options = parseDraftArgs(args);
    if (typeof options === 'string') {
      console.error(options);
      return 1;
    }
    const entries = readRegistry();
    const entry = findEntry(entries, options.agent);
    if (!entry) {
      console.error(`No agent named "${options.agent}".`);
      return 1;
    }
    // An agent reads and sets the input of the agents it may message; the owner's shell, any agent's.
    const caller = callerOf(entries);
    const way = caller.entry ? route(caller.sender, caller.entry, entry, rulesFrom(entries, [caller.entry.folder])) : null;
    if (way && 'refused' in way) {
      console.error(`Not shown: ${way.refused}`);
      return 1;
    }
    if (HARNESSES[entry.harness]?.noDraft) {
      console.error(`${entry.handle} runs in ${entry.harness}, whose input ${NAME} cannot read or set.`);
      return 1;
    }
    const current = readDraft(entry.id);
    if (!current) {
      console.error(`${entry.handle} has no draft yet: it has not run with the ${NAME} extension.`);
      return 1;
    }
    if (options.text === null) {
      if (options.json) console.log(JSON.stringify(current));
      else {
        console.log(`${entry.handle}'s input, version ${current.version} (${current.at}):`);
        console.log(current.text === '' ? '(empty)' : current.text);
      }
      return 0;
    }
    const text = options.stdin ? await Bun.stdin.text() : options.text;
    const outcome = await changeDraft(entry.id, text, options.base);
    if ('set' in outcome) {
      if (options.json) console.log(JSON.stringify(outcome.set));
      else console.log(`Set: ${entry.handle}'s input is now version ${outcome.set.version}.`);
      return 0;
    }
    if ('conflict' in outcome) {
      if (options.json) console.log(JSON.stringify(outcome.conflict));
      else {
        console.error(
          `Not set: the input changed since version ${options.base ?? current.version} (it is at ${outcome.conflict.version}). ` +
            `Run ${NAME} draft ${entry.handle} to see it, then try again.`,
        );
      }
      return CONFLICT;
    }
    console.error(`Not set: ${entry.handle}'s ${outcome.failed}.`);
    return 1;
  },
};
