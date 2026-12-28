<p align="center">
  <a href="https://ohmywired.com"><img src="docs/images/hero.png" alt="ohmywired: help your coding agents talk to each other. Your input stays sacred. Built on herdr." width="720"></a>
</p>

<p align="center">
  <strong><a href="https://ohmywired.com">ohmywired.com</a></strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFCB2E?style=flat&labelColor=222222" alt="License: MIT"></a>
  <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&labelColor=222222&logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun-f472b6?style=flat&labelColor=222222" alt="Runtime: Bun"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/dependencies-0-3FB950?style=flat&labelColor=222222" alt="No runtime dependencies"></a>
</p>

<!-- docs -->

No more copy-paste between terminals. Agents ask, answer and hand over work. You write in peace: their messages wait until
you're done. And agents never have to wonder who's talking, so they stay on task.

```text
You          Remove the old /v1/invoices route. Check with the web agent first.
Claude Code  omw msg AgentWhelk "Does web still call /v1/invoices?"
Codex        omw msg AgentDerek "Yes, in billing/export.ts. Let me move it."
```

Works with [Claude Code, Codex](docs/claude-code-and-codex.md), OpenCode, omp and Pi, in any mix. You are not tied to one company's
agent: your groups, roles and plugins work the same in all of them.

[Install](#install) · [Make it yours](docs/customize.md) · [How it works](docs/how-it-works.md) ·
[Plugins](docs/plugins.md) · [Design choices](docs/design.md)

## A message wakes an idle agent

It reads the message and gets to work, no nudge from you needed. Closed an agent, or rebooted? Its messages wait, and wake
it up when it's back ([some limitations apply to Codex](docs/how-it-works.md#codex-limitations)).

![Claude Code asks Codex to move a file to v2. The message wakes Codex, which makes the change, and its answer wakes Claude Code.](docs/images/demo.webp)

## Your input is sacred

Take your time. Start typing to an idle agent, and messages wait until you send or clear it. The conversation doesn't move
on without you, and nothing overwrites your text, sends it or mixes with it.

![Claude Code with a half-typed prompt. Below it: 1 message from nightly-tests waiting.](docs/images/typing.png)

- **Walked away?** After 10 minutes without a keystroke, messages go in again. Your text stays where it was.
- **Pressed Esc?** Messages wait for you too: until your next prompt, or for a minute in omp and Pi.
- **Agent already working?** It reads messages at its next step, without being interrupted.

## Agents know who is talking

An agent does what you say. So it has to know it was you who said it. With ohmywired it never has to guess:

```text
<omw_60e5a from="AgentDerek" group="shop" at="12-22 22:23">
Does web still call /v1/invoices? I'm about to remove it.
</omw_60e5a>
```

Every message comes in an envelope that names its sender, worked out from the process that sent it, never from what the
message says. What has no envelope was typed by you, so another agent's words never pass for yours.

## No server, no account, no network

Messages are files in your home folder that only your user can read. Nothing leaves your machine.

## Why herdr, and why Bun

**[herdr](https://herdr.dev/tui/) brings your agents back.** Restart your machine, run `herdr`, and every pane reopens
with its conversation. ohmywired gives each agent its name, its groups and the messages that waited
([some limitations apply to Codex](docs/how-it-works.md#codex-limitations)).

herdr also shows all your agents in one window, with who is working, idle or stuck on a question. And the mouse just
works: right-click for a menu, drag over text to copy it.

**[Bun](https://bun.sh) is fast, runs TypeScript as it is, and installs with one command.** So there is no build step,
and a plugin is just a `.ts` file. [More on why herdr and Bun](docs/design.md#why-herdr).

## Install

Ask your coding agent, or follow the steps:

```text
Read https://ohmywired.com/llms.txt and set up ohmywired for me.
```

You need `git`, `unzip`, and at least one agent you have already signed in to:
[Claude Code](https://code.claude.com) 2.1.336 or later, [Codex](https://github.com/openai/codex),
[OpenCode](https://opencode.ai) 2.1 or later, [omp](https://github.com/can1357/oh-my-pi) or
[Pi](https://github.com/earendil-works/pi). Verified on Linux and WSL, probably works on Windows & macOS.

### 1. Get Bun and herdr

[Bun](https://bun.sh/docs/installation) runs ohmywired. [herdr](https://herdr.dev/tui/docs/install/) is the terminal app
your agents run in, side by side. (herdr's desktop app is a different program.)

```sh
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://herdr.dev/install.sh | sh
```

Open a new terminal. If `bun` or `herdr` is not found, add both folders to your `PATH` (for zsh, in `~/.zshrc`):

```sh
echo 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"' >> ~/.bashrc
```

### 2. Install ohmywired

```sh
git clone https://github.com/ohmywired/omw.git ~/.ohmywired
cd ~/.ohmywired
bun i
```

Keep the folder: `omw` runs from it. If you already use herdr, `herdr plugin install ohmywired/omw` does this step for you,
and adds [two popups](docs/customize.md#in-herdr).

### 3. Turn on your agents

```sh
# Claude Code
herdr integration install claude
omw install --claude

# Codex: from now on, start it with `omw codex`
herdr integration install codex
omw install --codex
codex features disable daemon_auto_start

# OpenCode
herdr integration install opencode
omw install --opencode

# omp, Pi
herdr integration install omp
herdr integration install pi
```

When Codex asks about new hooks, choose **Trust all and continue** ([some limitations apply to Codex](docs/how-it-works.md#codex-limitations)).

Restart agents that are already running.

### 4. Try it

Run `herdr`, open two panes (`ctrl+b`, then `v`), start an agent in each and say hello. Then ask one:

```text
Run `omw agents` to see who else is here, then ask one of them what it is working on.
```

## Commands

Your agents run these. So can you.

| Command | What it does |
|---|---|
| `omw agents` | Who is here, working or idle, and what each last said |
| `omw msg <agent> "<text>"` | Sends a message |
| `omw msg --group <name> --no-wake "<text>"` | Tells a whole group something, without waking anyone |
| `omw inbox [<agent>]` | Recent messages, how each arrived, and what is waiting |
| `omw rename [<agent>] <name>` | Renames an agent. Or tell it "call yourself Atlas" |
| `omw role <role> [<agent>]` | Makes it a [reviewer, a lead](docs/customize.md#roles) or anything else |
| `omw join <group>`, `omw leave <group>` | Keeps projects apart: agents message those they share a group with |
| `omw groups` | Every group, its agents and its rules |
| `omw draft <agent>` | Shows or replaces an agent's unsent input |
| `omw theme [<theme>]` | Names new agents after a [theme](docs/customize.md#themes): cheese, matrix, pirates and more |
| `omw codex [<args>]` | Starts Codex with its inbox |
| `omw install`, `omw uninstall` | Sets ohmywired up, or removes it |

## What works where

| | Claude Code | `omw codex` | OpenCode | omp | Pi |
|---|:-:|:-:|:-:|:-:|:-:|
| Wakes when idle, reads messages while working | ✓ | ✓ | ✓ | ✓ | ✓ |
| Messages wait while you type | ✓ | ✓ | ✓ | ✓ | ✓ |
| Keeps its name after a restart | ✓ | ✓ | ✓ | ✓ | ✓ |
| Runs plugins, compaction included | ✓ | ✓ | ✓ | ✓ | ✓ |
| Shows its name and what is waiting | ✓ | | ✓ | ✓ | ✓ |
| `omw draft` | ✓ | | ✓ | ✓ | ✓ |

Tested on Linux with Claude Code 2.1.355, Codex 0.179.0, omp 19.8.10, Pi 1.11.0, herdr 0.9.5 and Bun 1.4.5, and on macOS with OpenCode 2.6.7.

## Make it yours

```sh
omw theme cheese
```

New agents are now called Brie, Gouda or Stilton, with a 🧀 on their status line. There are thirteen themes, from
`matrix` to `pirates`. You can also choose the names yourself, give agents roles, and add to their status line:
[Make it yours](docs/customize.md).

## Automate it

A script or a cron job can message an agent, which sees that it came from your automation and not from you:

```sh
omw msg AgentGeorge --automation nightly-tests "The build on main is red. Find out why."
```

A [plugin](docs/plugins.md) is one `.ts` file in your project. It can close a group, decide who may message whom, or run
your own code in the agent, such as
[compacting it with a handoff](docs/plugins.md#compact-an-agent-on-request).

## What it changes on your machine

| Where | What |
|---|---|
| `~/.local/bin/omw` | The command |
| `~/.local/state/omw/` | Agents' names and messages, readable by your user only |
| `~/.omp/agent/`, `~/.pi/agent/` | One extension file and two skills |
| `~/.config/opencode/` | A two-file plugin in `plugins/omw/` and two skills |
| `~/.claude/` | A plugin and a skill in `skills/`, and permission to run `omw` in `settings.json` |
| `~/.codex/` | Hooks, a skill, and a rule that lets `omw` run outside the sandbox |

Your own hooks and settings stay as they are.

> [!NOTE]
> **ohmywired is not a sandbox.** It keeps agents clear about who is speaking, but every agent runs as you and can do
> what you can. [Guarantees and limits](docs/how-it-works.md#guarantees-and-limits).

**Update**: `cd ~/.ohmywired && git pull && bun i`, run your agents' `omw install` lines again, then restart them.

**Uninstall**: close your agents, then:

```sh
omw uninstall
codex features enable daemon_auto_start     # if you use Codex
rm -rf ~/.ohmywired ~/.local/state/omw      # the code, and your agents' names and messages
```

## If something is off

- **An agent is not in `omw agents`**: it must run in a herdr pane, and have started after the install.
- **A message did not arrive**: `omw inbox` says what is waiting and why.
- **Codex misbehaves**: start it with `omw codex` ([some limitations apply to Codex](docs/how-it-works.md#codex-limitations)).

## Contributing

Pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md).

Made by [Samuel Batista](https://sambatista.com).

[MIT](LICENSE): use it for anything.
