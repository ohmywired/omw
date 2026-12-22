/** The coding harnesses whose agents have an inbox. A registry entry's `harness` names one. */

export interface Harness {
  /** Its process's name, as the system lists it. */
  program: string;
  /** The command that opens an agent's conversation again. */
  resume: string;
  /** It has hooks only (hooks.ts): its input box is out of reach. */
  hooks?: true;
  /** Nothing of ours runs in it while it is idle: whoever sends to it wakes it. */
  senderWakes?: true;
}

export const HARNESSES: Record<string, Harness> = {
  omp: { program: 'omp', resume: 'omp --resume' },
  pi: { program: 'pi', resume: 'pi --resume' },
  codex: { program: 'codex', resume: 'codex resume', hooks: true, senderWakes: true },
  claude: { program: 'claude', resume: 'claude --resume', hooks: true },
};

/** The process names of every harness. */
export const PROGRAMS: ReadonlySet<string> = new Set(Object.values(HARNESSES).map((harness) => harness.program));
