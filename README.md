# ohmywired

**Your coding agents can message each other.** Run Claude Code, Codex, omp and Pi side by side in
[herdr](https://herdr.dev/tui/), and they ask, answer and hand over work with no copy-paste. The command is `omw`.

```text
You ask Claude Code
  Remove the old /v1/invoices route. Check with the web agent first.

Claude Code runs
  omw msg AgentWhelk "Does web still call /v1/invoices? I'm about to remove it."

Codex wakes up with
  <omw_60e5a from="AgentDerek" group="shop" at="12-22 22:23">
  Does web still call /v1/invoices? I'm about to remove it.
  </omw_60e5a>

and answers
  omw msg AgentDerek "Yes, in billing/export.ts. Give me a minute to move it."
```

- **Messages arrive at the right moment.** An idle agent wakes up. A working one gets the message at its next step,
  without being interrupted. Messages wait on disk, so they survive a restart.
- **Agents know who is talking.** Every message names its sender. What has no envelope was typed by you, so another
  agent's request never passes for yours.
- **No server, no account, no network.** Messages are files in your home folder.

[Website](https://ohmywired.com) · [How it works](docs/how-it-works.md) · [Plugins](docs/plugins.md) ·
[Design choices](docs/design.md)

## Install

You need Linux, or WSL on Windows (macOS and native Windows have code paths but are untested), with `git` and `unzip`,
and at least one agent, signed in and started once: [Claude Code](https://code.claude.com),
[Codex](https://github.com/openai/codex), [omp](https://github.com/can1357/oh-my-pi) or
[Pi](https://github.com/earendil-works/pi).

### 1. Get Bun and herdr

[Bun](https://bun.sh/docs/installation) runs ohmywired. [herdr's terminal app](https://herdr.dev/tui/docs/install/) runs
your agents side by side, and ohmywired only serves agents in its panes. herdr's desktop app is a different program.

```sh
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://herdr.dev/install.sh | sh
```

Open a new terminal and check that `bun --version` and `herdr --version` both work. If one is not found, add both
folders to your `PATH` (for zsh, in `~/.zshrc`), then open another terminal:

```sh
echo 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"' >> ~/.bashrc
```

### 2. Install ohmywired

```sh
git clone https://github.com/ohmywired/omw.git ~/.ohmywired
cd ~/.ohmywired
bun i
```

This puts `omw` in `~/.local/bin` and sets up omp and Pi if you have them. Keep the folder: `omw` runs from it.

### 3. Turn on your agents

Run the lines for each agent you use:

```sh
# Claude Code
herdr integration install claude
omw install --claude

# Codex
herdr integration install codex
omw install --codex
codex features disable daemon_auto_start

# omp or Pi: bun i did the rest
herdr integration install omp
herdr integration install pi
```

`herdr integration install` lets herdr reopen each conversation after a reboot.

**Codex** asks you to review the new hooks the next time you start it: choose **Trust all and continue**.
`daemon_auto_start` must be off because Codex's shared background server cannot tell panes apart. You lose what depends on that server, such as
remote control.

Agents that are already running join when you restart them.

### 4. Try it

1. Run `herdr` and open two panes (`ctrl+b`, then `v`).
2. Start an agent in each, in any folders. They can be different agents.
3. Say hello in each, then ask one of them:

   ```text
   Run `omw agents` to see who else is here, then ask one of them what it is working on.
   ```

The other agent wakes up, answers, and its answer comes back to the first. In Claude Code, a message shows as
`Stop hook feedback`. `omw inbox --full` has every message's text.

## Groups

Agents message each other when they share a group. Without one, an agent is in `personal`, so everything works from the
start. Use groups to keep projects apart:

```text
Join the ohmywired group atlas, see who is in it, and tell them what you are working on.
```

An agent can join itself (`omw join atlas`), or you can add it from your shell (`omw join atlas AgentGeorge`). A group
can span any number of folders.

## Commands

Your agents run these. So can you, from any shell.

| Command | What it does |
|---|---|
| `omw agents` | Who is here: groups, folder, working or idle, and what each last said |
| `omw msg <agent> "<text>"` | Sends a message. From your shell it is marked `unverified`, as no agent sent it |
| `omw inbox [<agent>]` | Recent messages, how each was delivered, and what is still waiting |
| `omw join <group>`, `omw leave <group>` | Changes groups. From your shell, add the agent's name |
| `omw groups` | Every group, its agents and its rules |
| `omw draft <agent>` | Reads or replaces the unsent text in an agent's input box (omp and Pi) |
| `omw install`, `omw uninstall` | Sets up or removes ohmywired |

`omw help` lists every option.

## What works where

| Feature | Claude Code | Codex | omp | Pi |
|---|:-:|:-:|:-:|:-:|
| Wakes when idle | ✓ | ✓ | ✓ | ✓ |
| Gets messages while working | ✓ | ✓ | ✓ | ✓ |
| Keeps its name after a restart | ✓ | ✓ | ✓ | ✓ |
| Has a name from | opening | first prompt | opening | opening |
| Status line, `omw draft` | | | ✓ | ✓ |
| Plugins | rules only | rules only | full | full |

Tested on Linux with Claude Code 2.1.355, Codex 0.179.0, omp 19.8.10, Pi 1.11.0, herdr 0.9.5 and Bun 1.4.5.

## Automate it

Send a message from a script or a cron job, and the agent knows it came from your automation:

```sh
omw msg AgentGeorge --automation nightly-tests "The build on main is red. Find out why."
```

[Plugins](docs/plugins.md) go further: close a group, decide which roles may message which, keep a workspace private,
or run your own code in an agent. A plugin is one `.ts` file in a project's `.agents/omw/plugins/`. The `omw-plugins`
skill teaches omp and Pi to write one.

## What it changes on your machine

| Where | What |
|---|---|
| `~/.local/bin/omw` | The command |
| `~/.local/state/omw/` | Agents' names and messages, readable by your user only |
| `~/.omp/agent/`, `~/.pi/agent/` | One extension file and two skills, if you have omp or Pi |
| `~/.claude/` | With `--claude`: hooks and permission to run `omw` in `settings.json`, and a skill |
| `~/.codex/` | With `--codex`: hooks in `hooks.json`, a rule that lets `omw` run outside the sandbox, and a skill |

Your own hooks and settings stay as they are.

**Update**: `cd ~/.ohmywired && git pull && bun i`, then restart your agents. If you use Claude Code or Codex, run
their `omw install` line again.

**ohmywired is not a sandbox.** It keeps agents clear about who is speaking, but every agent runs as you and can do
what you can. [Guarantees and limits](docs/how-it-works.md#guarantees-and-limits).

## Uninstall

Close your agents, then:

```sh
omw uninstall
codex features enable daemon_auto_start     # if you use Codex
rm -rf ~/.ohmywired ~/.local/state/omw      # the code, and your agents' names and messages
```

An agent you leave open reports failed hooks until you restart it. herdr, Bun and herdr's own hooks stay.

## If something is off

- **`omw`, `bun` or `herdr` is not found**: see the `PATH` line in [step 1](#1-get-bun-and-herdr).
- **An agent is not in `omw agents`**: it must run in a herdr pane and have started after the install. Codex appears
  after its first prompt, once you trust its hooks.
- **A message did not arrive**: `omw inbox` says what is waiting and why. After you press Esc, messages wait until you
  send something.

[Contributing](CONTRIBUTING.md) · Made by [Samuel Batista](https://sambatista.com). [Apache-2.0](LICENSE)
