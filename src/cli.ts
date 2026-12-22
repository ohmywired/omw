#!/usr/bin/env bun
import { COMMANDS } from './commands/index.ts';
import { NAME, PRODUCT } from './lib/name.ts';

/** `omw <command> [args]`: messaging between the agents on this machine, in groups. */

function help(): string {
  const width = Math.max(...COMMANDS.map((command) => command.name.length));
  const lines = [`${PRODUCT} (${NAME}): messaging between the agents on this machine, in groups.`, ''];
  for (const command of COMMANDS) {
    lines.push(`  ${NAME} ${command.name.padEnd(width)}  ${command.summary}`);
    if (command.usage) lines.push(`  ${' '.repeat(NAME.length + width + 3)}${command.usage}`);
  }
  return lines.join('\n');
}

/** Runs one command; resolves to its exit code. */
export async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    console.log(help());
    return 0;
  }
  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (!command) {
    console.error(`No command "${name}".\n\n${help()}`);
    return 1;
  }
  try {
    return await command.run(args);
  } catch (error) {
    console.error(`${NAME} ${name}: ${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
