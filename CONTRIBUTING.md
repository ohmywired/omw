# Contributing

Pull requests are welcome. Keep them small, understand what you submit, and show that it works.

## Before you start

- **A fix, a doc change, something narrow**: open a pull request.
- **A new feature, a new dependency, another agent, a change to when messages go in**: open an issue first and say what
  you want to do. It saves you work we would not merge.

## Set up

```sh
bun i --ignore-scripts                          # dependencies only: does not touch your home folder
bun run check                                   # types, then tests
```

Run this checkout's inbox in one agent, in a herdr pane:

```sh
omp --no-extensions -e src/omp/extension.ts
pi --no-extensions -e src/pi/extension.ts
bun src/cli.ts codex
```

For Claude Code, `bun src/cli.ts install --claude` points your Claude Code at this checkout. Tests write only to
`.private/tmp/`.

## Where things are

| Where | What |
|---|---|
| `src/commands/` | The `omw` command, one file per subcommand |
| `src/omp/extension.ts` | The inbox: identity, delivery, the envelope, the agent's instructions |
| `src/pi/`, `src/claude/`, `src/codex/` | What fits that inbox to each agent |
| `src/lib/bridge.ts` | Runs it beside an agent it cannot be loaded in: Claude Code, Codex |
| `src/lib/plugins.ts` | The plugin API, documented in `docs/plugins.md` |
| `src/lib/name.ts` | The command's name: write `omw` nowhere else in code |

## What we ask of a change

- **It works, and you saw it work.** Passing checks are not enough. Run the agent, send the message, and write in the
  pull request what you did and what happened. For a bug, reproduce it first.
- **It has a test that fails without it.** `docs/how-it-works.md` and `docs/plugins.md` stay true to the code.
- **It never touches unsent input, and never blurs who is speaking.** These two are the point of ohmywired.
- **It fails loudly when it loads**, naming the bad value, and never takes the agent down.
- **It adds no dependency** that Bun's or Node's own APIs can replace.
- **Its words are plain and short**, in what the command prints and in the docs.

## Using AI

Use any agent you like. You answer for the result: read every line, run it yourself, and write at least one sentence
of the pull request in your own words. We close pull requests nobody has read.

## Security

Found a way for a message to pass for its reader's owner, or to leave its envelope? Report it
[privately](https://github.com/ohmywired/omw/security/advisories/new), not in an issue.
[What ohmywired does not protect against](docs/how-it-works.md#guarantees-and-limits).

Contributions are licensed under [Apache-2.0](LICENSE).
