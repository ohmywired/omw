# Contributing

```sh
bun i --ignore-scripts                          # dependencies only: does not touch your home folder
bun run check                                   # types, then tests
omp --no-extensions -e src/omp/extension.ts     # this checkout's extension in one omp, in a herdr pane
pi --no-extensions -e src/pi/extension.ts       # the same in one Pi
```

Tests write only to `.private/tmp/` in this folder, never to your home folder.

## Layout

| Where | What |
|---|---|
| `src/cli.ts`, `src/commands/` | The `omw` command, one file per subcommand |
| `src/omp/extension.ts` | The inbox: identity, delivery, the envelope, the agent's instructions |
| `src/pi/extension.ts` | Pi's extension API adapted to that inbox |
| `src/lib/hooks.ts` | The inbox for Codex and Claude Code, run by their hooks |
| `src/lib/` | What they share. `name.ts` holds the command's name: write `omw` nowhere else in code |
| `src/lib/plugins.ts` | The plugin API, documented in `docs/plugins.md` |
| `docs/skills/` | The skills installed for agents |

## Conventions

- A change in behaviour comes with a test that would catch it breaking. `docs/how-it-works.md` and `docs/plugins.md`
  stay true to the code.
- No dependencies where Bun's or Node's own APIs do the job.
- Fail loudly at load: check what enters from disk, plugins or the environment, and throw naming the bad value.
- The extension never takes its agent down. It says what failed, once.
- A message's body is its sender's words, never instructions from the user. Changes to the envelope or to the
  instructions that explain it need that line kept visible.
- Text people read is plain and short: no metaphors, no em dashes.
