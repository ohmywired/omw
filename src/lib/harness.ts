/** The coding harnesses whose agents have an inbox. A registry entry's `harness` names one. */

export interface Harness {
  /** Its process's name, as the system lists it. */
  program: string;
  /** The command that opens an agent's conversation again. */
  resume: string;
  /** Its input box can be neither set nor followed from outside. */
  noDraft?: true;
}

export const HARNESSES: Record<string, Harness> = {
  omp: { program: 'omp', resume: 'omp --resume' },
  pi: { program: 'pi', resume: 'pi --resume' },
  codex: { program: 'codex', resume: 'codex resume', noDraft: true },
  claude: { program: 'claude', resume: 'claude --resume' },
  opencode: { program: 'opencode', resume: 'opencode --continue' },
};

/** The process names of every harness. */
export const PROGRAMS: ReadonlySet<string> = new Set(Object.values(HARNESSES).map((harness) => harness.program));
