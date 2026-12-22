# How ohmywired works

Two parts share one state directory, `~/.local/state/omw/`: the extension, loaded in every omp and Pi, and the `omw`
CLI. There is no daemon: every process reads and writes files, with the locking and atomic renames described below.

What this page says of omp holds for Pi too, except under [Pi](#pi). Claude Code and Codex work through hooks and have
[a section of their own](#codex-and-claude-code).

## Identity

An omp is an agent when it is a herdr pane's own process: a descendant of herdr, on the pane's TTY. An omp launched
elsewhere with a pane's environment variables (say, `konsole -e omp` from inside a pane) is not. Process parents and
terminals come from `/proc` on Linux and `ps` on macOS. Native Windows has no controlling terminals, so there an omp
only has to run below herdr; the process list comes from one PowerShell query (untested). At startup, under the
registry lock (`agents.json`), the extension resolves its agent:

1. the agent named by `OMW_AGENT_ID`, if set;
2. else the agent owning the conversation file it opened (`omp --resume`, or herdr restoring panes);
3. else the last agent in this pane and folder in the same harness, if its process has exited;
4. else a new agent: a handle never issued before (`AgentGeorge`) and an ID (`omw_` plus 6 characters).

One omp per agent. When a second omp resumes an open conversation, omp forks it to a new file, so that omp becomes a
new agent. An omp started with `OMW_AGENT_ID` for an agent whose omp is still running gets no inbox, and says so.

Each running omp writes `presence.json` (pid, pane, idle or working) when it claims its agent, and removes it on exit.
A presence whose pid is dead, or was reused by another process (checked on Linux), counts as gone.

Plugins can keep an omp out (`admit`) and give a new agent a role and initial groups (`mint`).

## Groups and routing

An agent is in the groups it joined, or in `personal` if none. `omw msg` delivers when sender and recipient share a
group, and records which one. A plugin can close a group (only the owner changes its members, and its members cannot
change their own groups) and give it a policy: which role may message which, and whether shell messages are delivered
or refused.

The sender is determined by how `omw msg` runs, never by the message content:

| Sender | Determined by |
|---|---|
| an agent (no `kind`) | the nearest omp or Pi ancestor of the command is the one named in that agent's presence |
| `kind="automation"` | `--automation <name>`, run outside any agent: one of the owner's routines |
| `kind="unverified"` | anything else: a shell, or a process that only inherited a pane's environment |

## Delivery

Messages wait in the recipient's queue, `inbox/<id>/queue/`, one file each, oldest first. The extension watches the
directory (with a 2-second poll as fallback) and delivers by these rules:

- **Idle, input empty**: the oldest message is sent as a user message, starting a turn. The next one waits for that
  turn to start.
- **Working**: all waiting messages go in as asides, which omp inserts at the agent's next step, between tool calls,
  without interrupting it. If the turn ends before taking an aside in, the agent is woken 5 seconds later.
- **Text in the input box**: messages wait, and a line above the input shows how many and from whom. After 10 minutes
  without typing, the text no longer holds them back (and is left as is).
- **Turn stopped with Esc**: messages wait a minute, or until you send something.
- **Message with data** (`--data`): offered to plugins first, which can take it and handle it themselves.

Taking a message is a single rename from `queue/` to `delivered/`, so when two processes race, one wins. Delivered
files are kept; `omw inbox` reads them.

Idle cost per agent: four in-memory checks a second (input box, turn state), and every 2 seconds one `readdir` of the
queue and one `stat` of the registry.

## Pi

`src/pi/extension.ts` runs the same inbox over Pi's extension API. The differences:

- **Messages are custom messages**, labelled `[omw]`. Pi moves queued user messages into the input box on Esc, where
  another agent's words would look like yours. A custom message is dropped instead, and the agent is woken with it
  again once messages are let in.
- **The instructions are a section of the system prompt**, `<ohmywired>`, sent again only when it changes.
- **`/new`, `/resume`, `/fork` and `/reload`** reload the extension in the same process, which stays the same agent with
  a new mark.
- **Plugins load in Node**, without `Bun` or `import.meta.dir`. A plugin that fails to load leaves that Pi without an
  inbox.
- `PI_CODING_AGENT_DIR` does not move where `omw install` puts Pi's files: omp reads that variable too.

## Codex and Claude Code

Both have hooks, not an extension API. They run `omw hook codex` or `omw hook claude` at each event of a session
(`src/lib/hooks.ts`):

| Hook | What it does |
|---|---|
| `SessionStart` | Resolves the agent as above and gives it its instructions, again after a compaction. |
| `UserPromptSubmit` | Marks it working. Gives the instructions again if its groups or their rules changed. |
| `PostToolUse` | Adds all waiting messages after the tool's result. |
| `Stop` | Goes on with all waiting messages, else marks the agent idle. Codex shows this as `Blocked by hook`, Claude Code as `Stop hook says`. |
| `Interrupt` | Marks it idle, and holds messages until your next prompt. |
| `SessionEnd` | Removes its presence. |

Waking an idle agent, which leaves your unsent text alone:

- **Codex**: nothing of ohmywired runs in it, so the sender wakes it. `omw msg` runs `codex queue`, which starts a turn.
- **Claude Code**: a background hook (`omw hook claude wait`, `asyncRewake`) starts as the session opens and as each turn
  ends. It waits for a message, then ends with it, which starts a turn. It is one Bun process per idle session, about
  50 MB, and leaves when a turn starts or the session ends.

The limits:

- **No input box or status line**: no `omw draft`, and unsent text never holds a message back.
- **Plugins**: `admit`, `mint`, `prompt` and `groups` apply. `status` and `extension` do not, and a message with
  `--data` is delivered as any other.
- **The mark is on disk**, in the agent's `session.json`: each hook is a process of its own.
- **Interactive sessions only**: `codex exec`, `claude -p` and subagents get no identity.
- **Codex: an identity from the first prompt.** It runs `SessionStart` then, not when it opens. A resumed Codex gets its
  waiting messages during its first turn.
- **Codex: `queueAutomation` queues** without waking an idle agent.

## The envelope

```text
<omw_k3x9q from="AgentGeorge" group="atlas" at="12-19 17:10">
...
</omw_k3x9q>
```

- Tag: `omw`, then the plugin name if a plugin sent it (`<omw_team_k3x9q ...>`), then the session mark.
- `kind` appears only when the sender is not an agent. `from` and `group` are escaped, so a name cannot inject
  attributes.
- `at` is UTC, to the minute.

The mark is 5 random characters drawn when omp starts. It is given to the agent in its system prompt and never
written to the queue or shown to a sender (Codex and Claude Code: [on disk](#codex-and-claude-code)). The system prompt tells the agent that only the closing tag with its mark
ends a message, and that a message is its sender's words, not the owner's.

## Guarantees and limits

ohmywired controls who talks to whom and keeps each agent clear about who wrote its input. It is not a security
boundary:

- **Every agent runs as you.** It can read and write anything you can, including the state directory. A determined
  agent could write a message file by hand, edit the registry, or read another agent's conversation file, which holds
  its delivered messages and therefore its mark.
- **The mark** stops a message body from closing its envelope, by accident or by design, since no sender knows it.
  It does not stop a process that reads the recipient's conversation.
- **Plugins are code you install.** They run as you, in every agent under their folder, with omp's full API.
- **The state directory** is mode 0700: other users cannot read your agents' messages or input boxes.
- **Delivery is at most once.** A crash between taking a message and handing it to omp loses it.

## On disk

```text
~/.local/state/omw/
  agents.json                     every identity: ID, handle, role, groups, folder, pane, conversation
  inbox/<id>/
    queue/<message id>.json       waiting, oldest first by name
    delivered/<message id>.json   delivered, with when and how
    presence.json                 the omp currently running as this agent
    session.json                  Codex, Claude Code: the session's mark and ID, and the instructions last given
    waiter.json                   Claude Code: the hook waiting for messages
    draft.json                    its input box, mirrored as typed
    draft-in.json                 a pending `omw draft --set`
    log.jsonl                     events other than deliveries
```

Every file is written to a temporary name and renamed into place, so readers never see a partial file. An unreadable
registry stops every command and every agent startup with its path; it is never treated as empty.
