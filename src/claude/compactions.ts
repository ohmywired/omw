import { closeSync, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';

/**
 * Claude Code's compactions, as its conversation file records them. The file rather than a `session.compact` hook: on
 * Team and Enterprise accounts, and where an administrator manages Claude Code, its built-in security plugin skips that
 * hook.
 */

export interface Following {
  /** Reads what was added to the file since the last look; resolves once each compaction in it has been heard. */
  look(): Promise<void>;
  stop(): void;
}

/** As the record's own field: a quote inside a message is escaped. */
const BOUNDARY = '"subtype":"compact_boundary"';

/** Calls `heard`, with the conversation's size before, for each compaction from now on. */
export function followCompactions(file: string, heard: (tokensBefore: number | undefined) => Promise<void>): Following {
  let position = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  let watcher: FSWatcher | undefined;
  let reading = Promise.resolve();
  /** One read at a time, so that a look asked for during another still ends after every compaction was heard. */
  const look = () => (reading = reading.then(read));

  async function read() {
    const size = statSync(file, { throwIfNoEntry: false })?.size;
    // Written at the first message.
    if (size === undefined) return;
    watcher ??= watch(file, () => void look());
    if (size <= position) return;
    const added = Buffer.allocUnsafe(size - position);
    const fd = openSync(file, 'r');
    try {
      readSync(fd, added, 0, added.length, position);
    } finally {
      closeSync(fd);
    }
    // Up to the last whole line.
    const end = added.lastIndexOf(10) + 1;
    position += end;
    for (let at = added.indexOf(BOUNDARY); at !== -1 && at < end; at = added.indexOf(BOUNDARY, at + 1)) {
      const line = added.toString('utf8', added.lastIndexOf(10, at) + 1, added.indexOf(10, at));
      const { compactMetadata } = JSON.parse(line) as { compactMetadata?: { preTokens?: number } };
      await heard(compactMetadata?.preTokens);
    }
  }

  void look();
  return { look, stop: () => watcher?.close() };
}
