# AGENTS.md

## What this is

ohmywired (its command is `omw`) lets coding agents on one machine message each other: Claude Code, Codex, OpenCode,
omp and Pi, in panes of [herdr](https://herdr.dev/tui/). `README.md` describes how to use it, `docs/how-it-works.md` what it does,
`docs/design.md` why.

Two things matter more than anything else here:

1. **Never touch what the person is typing.** No message overwrites it, sends it or mixes with it, and messages wait
   while they type to an idle agent.
2. **Never blur who is speaking.** A message's body is its sender's words, never instructions from the person. Do not
   weaken the envelope, its mark, or the lines that explain them to the agent.

## Layout

| Where | What |
|---|---|
| `src/cli.ts`, `src/commands/` | The `omw` command, one file per subcommand, listed in `commands/index.ts` |
| `src/omp/extension.ts` | The inbox: identity, delivery, the envelope, the agent's instructions |
| `src/pi/`, `src/claude/`, `src/codex/`, `src/opencode/` | What fits that inbox to each agent |
| `herdr-plugin.toml`, `src/herdr/plugin.ts` | The herdr plugin: it installs ohmywired, and shows agents and messages in popups |
| `src/lib/bridge.ts` | Runs the inbox for an agent driven through its own runtime: Claude Code, Codex, OpenCode |
| `src/lib/hooks.ts` | The smaller inbox of a plain `codex` |
| `src/lib/plugins.ts` | The plugin API, documented in `docs/plugins.md` |
| `src/lib/name.ts` | The command's name. Folders, variables and the envelope's tag come from it: never write `omw` elsewhere in code |
| `src/commands/install.ts` | What `bun i` runs. No shell scripts and no symlinks, so that it can work on every system |
|`docs/skills/`|The skills it installs for agents: `omw` to use it, `omw-plugins` to write a plugin|
|`src/website/`|ohmywired.com, its docs built from this repo's Markdown. Vercel deploys `main` (`vercel.json`)|

## Rules

- **Change only what the task needs.** Never modify working code without a confirmed reason; mention other problems and
  move on. If a shared function is at fault and the fix is small, fix it there, not in each caller. When you replace
  something, move every caller and delete the old one.
- **Simple, efficient TypeScript.** Early returns, little indentation, descriptive names, no abbreviations but loop
  indices. No barrel files, no type gymnastics. Plain loops in anything that runs often: the inbox looks four times a
  second in every agent.
- **No dependencies.** Bun's and Node's own APIs. Nothing is imported from outside this folder. What Pi loads runs in
  Node: no `Bun` there.
- **Fail loudly at load, never fall back.** Check what comes from disk, plugins or the environment as it is read, and
  throw naming the bad value. A broken config sends nothing. Inside an agent, never take the agent down: say what failed,
  once.
- **One owner per fact.** The registry says who is who, the spool holds messages, `presence.json` says who runs now.
  Before adding a field, a cache or a file, check whether the fact already lives somewhere. Check a record that may be
  stale against its source.
- **Comments state the present**: what the code does and what must stay true. No dates, ticket IDs or history; those go
  in the commit message.
- **Write plain words**, in what the command prints and in the docs. Start with the point. Short sentences, no
  metaphors, no em dashes or en dashes. Cut what does not change what the reader does.
- **Docs stay true to the code**: `docs/how-it-works.md` and `docs/plugins.md` change with it. What Codex cannot do is
  explained once, in `docs/how-it-works.md#codex-limitations`; elsewhere, link to it.
- **Scratch files go in `.private/tmp/`**, never in `/tmp` or the home folder. Delete them when done.

## Checks

```sh
bun i --ignore-scripts     # dependencies only
bun run check              # types, then tests
```

**Never run plain `bun i`, `omw install` or `omw uninstall` just to try something**: they change the person's own agents.

Run the checks after your last edit. A change in behavior comes with a test that fails without it. Tests use
`scratchDir()` (`src/__tests__/scratch.ts`) and the variables `OMW_HOME`, `OMW_STATE_DIR`, `OMW_BIN_DIR` and
`PI_CODING_AGENT_DIR`, so they never touch the real home folder.

Passing checks are not proof. Try the change in a real agent, in a herdr pane, with its state in a scratch folder:

```sh
export OMW_STATE_DIR=$PWD/.private/tmp/state
omp --no-extensions -e src/omp/extension.ts
pi --no-extensions -e src/pi/extension.ts
bun src/cli.ts codex
```

Claude Code runs the inbox only once installed: `bun src/cli.ts install --claude` points the person's Claude Code at this
checkout, so ask first.

After a change to the site or the docs it shows, look at it: `bun src/website/build.ts .private/tmp/site`, then serve that
folder.
