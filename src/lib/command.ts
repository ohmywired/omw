/** One command: `omw <name> ...`. Each lives in its own file under src/commands and is listed in commands/index.ts. */
export interface Command {
  name: string;
  /** What it does, in one line; none for a command only a harness runs, which the help leaves out. */
  summary?: string;
  /** Its arguments. */
  usage: string;
  /** Does it; resolves to the exit code. */
  run(args: string[]): Promise<number>;
}

export interface Parsed {
  options: Record<string, string>;
  flags: Set<string>;
  rest: string[];
}

/**
 * Splits `--name value` options (only those in `valued`) and bare `--flag`s (only those in `flags`) from the other
 * arguments. Anything else starting with `--` is an error, returned as its message.
 */
export function parseOptions(args: string[], valued: string[], flags: string[] = []): Parsed | string {
  const options: Record<string, string> = {};
  const set = new Set<string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('--')) rest.push(arg);
    else if (flags.includes(arg.slice(2))) set.add(arg.slice(2));
    else if (valued.includes(arg.slice(2))) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) return `${arg} needs a value`;
      options[arg.slice(2)] = value;
    } else return `Unknown option ${arg}`;
  }
  return { options, flags: set, rest };
}

/** Rows as aligned columns, a line each. */
export function tableLines(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) =>
    row
      .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd(),
  );
}

/** Text on one line, cut to `max` characters. */
export function flat(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
}

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

/** `40s`, `12m`, `3h`, `2d`. */
export function age(ms: number): string {
  if (ms < 59_500) return `${Math.max(0, Math.round(ms / 1000))}s`;
  const m = minutes(ms);
  if (m < 120) return `${m}m`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}
