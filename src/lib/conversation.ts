import { closeSync, openSync, readSync, statSync } from 'node:fs';

/**
 * What an agent last said, read from the end of its conversation file (its harness's JSONL), so a conversation of
 * hundreds of megabytes costs only its last records.
 */

/** The largest chunk read at once: the first is smaller, as the last words mostly sit in the file's last kilobytes. */
const MAX_CHUNK = 1 << 20;

/**
 * Hands `visit` the lines of `file`, newest first, until it returns true or `maxBytes` have been read. Reads from the
 * end, a chunk at a time, each twice the last, up to MAX_CHUNK.
 */
export function eachLineBack(file: string, visit: (line: Buffer) => boolean, firstChunk = 64 << 10, maxBytes = Infinity): void {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size;
    let position = size;
    let chunkSize = firstChunk;
    // The start of the newest line not yet complete: its first bytes are in a chunk not read yet.
    let carry: Buffer | null = null;
    while (position > 0 && size - position < maxBytes) {
      const length = Math.min(chunkSize, position);
      chunkSize = Math.min(chunkSize * 2, MAX_CHUNK);
      position -= length;
      const chunk = Buffer.allocUnsafe(length);
      readSync(fd, chunk, 0, length, position);
      const text: Buffer = carry?.length ? Buffer.concat([chunk, carry]) : chunk;
      let end = text.length;
      // Buffer.lastIndexOf counts a negative offset from the end, so the search stops at the window's start by hand.
      for (let at = text.lastIndexOf(10, end - 1); at >= 0; at = end > 0 ? text.lastIndexOf(10, end - 1) : -1) {
        if (visit(text.subarray(at + 1, end))) return;
        end = at;
      }
      carry = text.subarray(0, end);
    }
    // What is left is the file's first line, when the whole file was read.
    if (position === 0 && carry) visit(carry);
  } finally {
    closeSync(fd);
  }
}

/** What an agent last said: its newest reply's text, and the recap omp wrote since. */
export interface LastWords {
  /** The newest assistant text, or null. */
  text: string | null;
  /** The newest recap (omp's `※ recap:`) written after the last prompt, or null: one from before no longer holds. */
  recap: string | null;
}

/** The text items of a message's content, joined; '' when it has none. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((item): item is { type: string; text: string } => (item?.type === 'text' || item?.type === 'output_text') && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

/** What one line of a conversation is, for lastWords: a recap, an assistant's text, a prompt, or none of them. */
function wordsLine(line: string): { recap: string } | { text: string } | 'prompt' | null {
  // Cheap filters first: a quote inside a message is escaped, so these appear only as the record's own fields.
  if (line.includes('"purpose":"recap"')) {
    const record = JSON.parse(line) as { type?: string; purpose?: string; completion?: { reply?: string } };
    if (record.type === 'model_usage' && record.purpose === 'recap' && record.completion?.reply) return { recap: record.completion.reply.trim() };
    return null;
  }
  if (!line.includes('"type":"message"') && !line.includes('"type":"user"')) return null;
  type Said = { type?: string; role?: string; content?: unknown };
  const record = JSON.parse(line) as { type?: string; message?: Said; payload?: Said };
  // Codex's records are `{ type: 'response_item', payload: { type: 'message', ... } }`, Claude Code's `{ type: 'assistant', message }`.
  const said =
    record.type === 'message' || record.type === 'assistant' || record.type === 'user'
      ? record.message
      : record.type === 'response_item' && record.payload?.type === 'message'
        ? record.payload
        : null;
  if (said?.role === 'user') return 'prompt';
  if (said?.role !== 'assistant') return null;
  const text = textOf(said.content);
  return text ? { text } : null;
}

/**
 * What the conversation in `file` last said: read back from its end to the newest assistant text, at most `maxBytes`
 * (a long tool output can stand between), so a turn that ended without text still shows the reply before it. The
 * newest recap counts only when written since the last prompt: an older one describes work that has moved on.
 * Nothing when it is unreadable.
 */
export function lastWords(file: string, maxBytes = 8 << 20, chunkSize?: number): LastWords {
  const words: LastWords = { text: null, recap: null };
  let pastPrompt = false;
  try {
    eachLineBack(
      file,
      (bytes) => {
        const line = bytes.toString('utf8').trim();
        if (!line) return false;
        let found: ReturnType<typeof wordsLine>;
        try {
          found = wordsLine(line);
        } catch {
          // omp is writing this line right now.
          return false;
        }
        if (found === 'prompt') {
          pastPrompt = true;
          return false;
        }
        if (found && 'recap' in found) {
          if (!pastPrompt) words.recap ??= found.recap;
          return false;
        }
        if (found) {
          words.text = found.text;
          return true;
        }
        return false;
      },
      chunkSize,
      maxBytes,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return words;
}
