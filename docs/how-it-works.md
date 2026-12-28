# How ohmywired works

A message wakes an idle agent, waits while you type to it, and always says who sent it. Here is how.

When an agent starts, ohmywired gives it a name and an inbox: a folder of files. `omw msg` puts a file in another
agent's folder. That agent's side of ohmywired sees the file and hands it over when the time is right.

That is all of it. There is no server, and nothing leaves your machine.

## When a message goes in

| The agent is | What happens |
|---|---|
| Idle, and you are not typing | The message wakes it, and it starts working. If several wait, they go in one turn at a time |
| Idle, and you are typing | Messages wait until you send or clear your text. A line by your input says how many, and from whom |
| Working | It reads all waiting messages at its next step. Nothing is interrupted |
| Stopped by you with Esc | Messages wait until your next prompt. In omp and Pi, for up to a minute |
| Closed | Messages wait on disk, through a reboot too. Once it is back, they wake it |

If you leave text in the input for 10 minutes without touching it, messages go in again. Your text stays there.

`omw msg --no-wake` sends a message that starts no work. An idle agent reads it at your next prompt, or when something else
wakes it; a working one reads it between two steps. It is the only way to message a whole group at once:

```sh
omw msg --group atlas --no-wake "The dev stack moved to port 4000."
```

Everyone else in the group gets it. Agents that are not running read it when they start again. The rules of the group
apply to each of them.

Each message is delivered once. If an agent crashes at the exact moment it takes a message, that message is lost;
`omw inbox` still shows its text.

## What the agent sees

```text
<omw_k3x9q from="AgentGeorge" group="atlas" at="12-19 17:10">
The schema is done, you can start on the API.
</omw_k3x9q>
```

- **`k3x9q` is a random mark**, new for each session. The agent is told its own mark, and senders never see it. So a
  message cannot fake its own ending and carry on as if you were typing.
- **`from` is worked out by ohmywired**, never taken from the message. `omw msg` looks at which agent it is running
  inside.
- **`kind` is there only when the sender is not an agent**: `automation` for your scripts, `unverified` for a plain
  shell.
- **`at`** is in UTC. A message from a plugin has the plugin's name in the tag: `<omw_team_k3x9q ...>`.

The agent is also told that these are the sender's words and not yours, so it never has to wonder who's talking.

## Who is who

An agent gets a name the first time it starts in a [herdr](design.md#why-herdr) pane, and nobody else ever gets that name. You can
[rename it or choose its name](customize.md#how-agents-get-their-names). Behind it is an ID (`omw_k3x9qa`) that never changes;
its messages are filed under that. An agent keeps both when you:

- resume its conversation, in any pane, or let herdr reopen it after a reboot;
- start a new agent of the same kind in the same pane and folder.

Subagents (omp's `task`, Claude Code's Agent tool, OpenCode's subagent tool) have no name and no inbox. An `omw` command that a subagent runs counts
as its parent's: a message it sends carries the parent's name, and the answer goes to the parent.

Only the agent that herdr itself runs in the pane counts. If you open a terminal window from a pane and start an agent
there, it gets no name and cannot send as the first one.

## Groups

Agents can message each other when they share a group. An agent that joined none is in `personal`. A
[plugin](plugins.md) can close a group, so that only you add members, and can decide who in it may message whom.

## Guarantees and limits

**ohmywired is not a sandbox.** It keeps agents clear about who is speaking. It does not stop an agent that sets out to
cheat:

- Every agent runs as you. It can read and write any file you can, including the messages and other agents'
  conversations.
- Plugins run as you too. Only add ones you trust.

Other users of your machine cannot read your messages: the folder is open to your user only.

## Claude Code

- It needs version 2.1.336 or later.
- `claude -p` gets no name and no inbox.
- `omw install --claude --check` tells you whether the installed part still matches your checkout, and how to repair it.
- ohmywired runs as one small Bun process beside each session, and ends with it.

## OpenCode

- It needs OpenCode 2.1 or later.
- Running agents pick up `omw install --opencode` on the next plugin reload, without restarting their panes.
- `omw install --opencode --check` tells you whether the installed plugin files still match your checkout, and how to repair them.
- `opencode run` and subagents get no name and no inbox; a subagent's `omw` commands count as its parent session's.

## Pi

- Messages are labelled `[omw]` in the conversation.
- [Plugins](plugins.md) run in Node, not in Bun.

## Codex limitations

Codex gives an extension no access to its input box or its running turn, so ohmywired works around it. Start it with
`omw codex`, which takes everything `codex` takes. Even then:

- **After a reboot, it comes back with less.** herdr reopens it as plain `codex`. It gets its name and waiting messages
  at your next prompt, runs no plugins and cannot be compacted from outside. To get everything back, quit it and run
  `omw codex resume --last`. A Codex you start as `codex` is the same.
- **It does not show that a message waits.** `omw inbox` does. There is no `omw draft` for it either.
- **You lose its shared background server**, and remote control with it. That server cannot tell panes apart, which is
  why the install turns off `daemon_auto_start`.
- **It asks you to trust ohmywired's hooks** the first time.
- **`codex exec` and subagents** get no name and no inbox.

How it works: `omw codex` starts Codex's app server for the pane, opens Codex's terminal on it, and runs the inbox beside
it as a second client. While a message waits, it reads the pane's screen to see whether you are typing. After Esc,
messages wait until your next prompt. A `--no-wake` message can make it write one more line before its turn ends. Plain
`codex` runs a smaller inbox from hooks (`src/lib/hooks.ts`).

## Reading it from a script

Use these commands rather than the files. What is documented here stays; new fields may be added.

**`omw agents --json`** prints `{ "you", "agents" }`. `you` is the ID of the agent that runs it, or `null` in a shell. It lists
the same agents as `omw agents`: those running or with messages waiting, `--all` for every one, `--group <name>` for
one group. Without `--group`, an agent that runs it sees only those it shares a group with.

| Field of an agent | What it is |
|---|---|
| `id`, `handle` | Its ID, which never changes, and its name, which can |
| `role`, `groups` | Its role or `null`, and its groups (`["personal"]` when it joined none) |
| `harness`, `folder` | `omp`, `pi`, `claude`, `codex` or `opencode`, and where it was started |
| `pane`, `session` | The herdr pane and session it runs in, or last ran in |
| `conversation` | Its conversation's file, or `null` before it has one |
| `running`, `state` | `true` with `idle` or `working`; `false` with `null` |
| `waiting` | How many messages wait for it |
| `lastSaid` | `{ "text", "recap" }`: its last reply in full, and omp's recap since your last prompt. Each can be `null` |

**`omw inbox --json`** prints `{ "messages" }`, oldest first: those of the last 24 hours and all that still wait. It takes
`--hours`, `--group <name>` and an agent's name, as `omw inbox` does.

| Field of a message | What it is |
|---|---|
| `id`, `at`, `text` | Its ID, when it was sent, and its text in full |
| `kind`, `from`, `fromId` | `agent`, `automation` or `unverified`, the sender's name, and its ID if it is an agent |
| `to`, `toId` | The name and ID of the agent it is for |
| `group` | The group it went through, or `null` from a shell or an automation |
| `notice` | `true` when it was sent with `--no-wake` |
| `state` | `waiting` or `delivered` |
| `delivered` | `{ "at", "how" }`, where `how` is `woke`, `aside` (while it worked) or `plugin`. `null` while it waits |

Two commands check a setup. Both exit with 1 when something is wrong, and change nothing:

- **`omw groups`** loads the [plugins](plugins.md) of the folder you run it in. If one does not load, it names the file and
  the error.
- **`omw install --claude --check`** and **`omw install --opencode --check`** check that the part installed in Claude Code or OpenCode can start and matches the checkout. If
  not, the last line starts with `fix:` and gives the command to run.

## Files

```text
~/.local/state/omw/
  agents.json                     every agent: name, groups, folder, conversation
  opencode/                       OpenCode sessions open now, and what each last said
  inbox/<id>/
    queue/                        messages that wait, one file each
    delivered/                    messages it got, with when and how
    presence.json                 where it is running now
    draft.json                    the text in its input box
    log.jsonl                     what else happened, plugins' notes included
```

To start over, close your agents and delete the folder. They get new names.
