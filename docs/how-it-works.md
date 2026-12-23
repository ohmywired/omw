# How ohmywired works

Two parts share one state directory, `~/.local/state/omw/`: the extension, loaded in every omp and Pi, and the `omw`
CLI. There is no daemon: every process reads and writes files, with the locking and atomic renames described below.

What this page says of omp holds for every harness, except where [Pi](#pi), [Claude Code](#claude-code) and
[Codex](#codex) say otherwise.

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
- **Idle, text in the input box**: messages wait, and a line by the input shows how many and from whom. After 10
  minutes without typing, the text no longer holds them back (and is left as is).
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

## Claude Code

A mod (Claude Code's extension module, installed in `~/.claude/skills/omw-inbox`) starts `omw bridge claude` beside the
session: one Bun process that runs the same inbox as omp's, and ends with the session. The mod reads the input box,
starts and stops turns, compacts, and draws the name and the waiting line. The differences:

- **Needs Claude Code 2.1.336 or later.**
- **After Esc**, messages wait until your next prompt, not a minute.
- **`claude -p` and subagents** get no identity.

## Codex

Codex has no way in for an extension, so `omw codex` starts Codex's own app server for the pane, opens Codex's terminal
on it, and runs the inbox beside it as a second client. It takes Codex's arguments (`omw codex resume --last`); a
subcommand that opens no conversation runs as plain `codex`. The differences:

- **The input box is read from the pane's screen**, only while a message waits. There is no `omw draft` and no waiting
  line: `omw inbox` shows what waits.
- **After Esc**, messages wait until your next prompt.
- **A compaction takes no instructions.** The agent gets its ohmywired instructions again after it.
- **What a plugin has to say** (`ui.notify`) is printed once you quit Codex.

### Plain `codex`

A Codex started without `omw`, as herdr does when it reopens your panes, has a smaller inbox, run by hooks
(`src/lib/hooks.ts`). It still wakes, reads messages while it works, and leaves your unsent text alone. But:

- It has an identity only from its first prompt on.
- No plugin code runs in it (`extension`, `status`), so nothing can compact it from outside.
- `daemon_auto_start` must be off: Codex's shared background server cannot tell panes apart. With it off you lose what
  depends on that server, such as remote control.
- `codex exec` and subagents get no identity.

To get the whole inbox back, quit it and run `omw codex resume --last`.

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
written to the queue or shown to a sender (plain `codex` keeps it in the agent's `session.json`, as each hook is a process of
its own). The system prompt tells the agent that only the closing tag with its mark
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
  codex/<pid>.sock                each `omw codex`'s app server
  inbox/<id>/
    queue/<message id>.json       waiting, oldest first by name
    delivered/<message id>.json   delivered, with when and how
    presence.json                 the omp currently running as this agent
    session.json                  plain codex: the session's mark and ID, and the instructions last given
    draft.json                    its input box, mirrored as typed
    draft-in.json                 a pending `omw draft --set`
    log.jsonl                     events other than deliveries
```

Every file is written to a temporary name and renamed into place, so readers never see a partial file. An unreadable
registry stops every command and every agent startup with its path; it is never treated as empty.
