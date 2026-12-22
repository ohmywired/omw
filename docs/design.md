# Design choices

## Why not type into the other agent's pane

A terminal multiplexer can already type into any pane. It breaks in three ways:

1. **It collides.** The text lands in whatever the agent, or you, had in the input box, and is lost if the agent is
   busy or restarting. ohmywired queues each message on disk and delivers it when the agent can take it.
2. **It hides who wrote it.** Typed text looks the same from you, another agent or a script, so an agent follows a
   peer's request as if it were yours. ohmywired wraps each message in an envelope that names the sender.
3. **It depends on the model remembering.** "Compact when your context is full" in a prompt is a suggestion. A plugin
   can take a message before the model sees it, and run the same steps every time
   ([example](plugins.md#compact-an-agent-on-request)).

## Why herdr

ohmywired needs to know which process is which agent. A herdr pane answers that, and herdr:

- shows every agent in one window, with which are working, idle or waiting on you;
- reopens each conversation after a reboot, and ohmywired gives each agent its name, groups and messages back;
- supports many coding agents, so ohmywired can add more.

## Why Bun

- **TypeScript as it is.** No build step: `bun i` installs, and a plugin is a `.ts` file in a folder.
- **No runtime dependencies.** Bun's and Node's own APIs cover files, processes and sockets.
- **Fast to start.** Agents run `omw` from their tools all day.

## Why omp and Pi get more

omp and Pi have extension APIs that reach the system prompt, the input box and the running turn. ohmywired runs inside
them. Claude Code and Codex have hooks: a command at fixed moments of a session. That is enough to deliver messages and
wake the agent, but not to draw a status line, read the input box or run a plugin's code
([details](how-it-works.md#codex-and-claude-code)).
