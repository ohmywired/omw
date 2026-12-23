/** Codex marks its input box, and each prompt in the conversation above it, with this. */
const PROMPT = '›';

const ESCAPE = /\x1b\[([0-9;]*)m/g;

/**
 * The text in Codex's input box, read from its pane's screen (with its ANSI styles), the first line of it; '' when it is
 * empty. The box is the last line with a prompt mark; what it shows when empty is dim, as is the mark of a sent prompt.
 */
export function inputOf(screen: string): string {
  const lines = screen.split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    const at = line.indexOf(PROMPT);
    if (at === -1 || line.slice(0, at).replace(ESCAPE, '').trim() !== '' || isDim(line.slice(0, at))) continue;
    const rest = line.slice(at + 1);
    return isDim(rest.slice(0, textStart(rest))) ? '' : rest.replace(ESCAPE, '').trim();
  }
  return '';
}

/** Where the first visible character of a styled line stands. */
function textStart(line: string): number {
  let at = 0;
  for (;;) {
    if (line[at] === '\x1b') at = line.indexOf('m', at) + 1;
    else if (line[at] === ' ') at++;
    else return at;
  }
}

/** Whether what follows these styles is dim. */
function isDim(styles: string): boolean {
  let dim = false;
  for (const [, codes] of styles.matchAll(ESCAPE)) {
    for (const code of (codes || '0').split(';')) {
      if (code === '2') dim = true;
      else if (code === '0' || code === '22') dim = false;
    }
  }
  return dim;
}
