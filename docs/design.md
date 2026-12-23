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

**Your agents survive a restart.** After a reboot, `herdr` reopens every pane with its conversation
(`herdr integration install` turns that on for each agent). ohmywired recognizes the conversation and gives the agent
its name, groups and waiting messages back. A Codex comes back as plain `codex`: it gets
them at your next prompt, and has [a smaller inbox](how-it-works.md#plain-codex) until you restart it with `omw codex`.

ohmywired also uses herdr to:

- **tell agents apart**: a pane says which process is which agent, so a sender is known by where it runs;
- **see that you are typing** to a Codex, by reading its pane's screen while a message waits;
- **keep a workspace out**: a plugin can ask which workspace an agent is in
  ([example](plugins.md#keep-a-workspace-out)).

You also get every agent in one window, with who is working, idle or stuck on a question. herdr supports more than 20
agents, so ohmywired can add more.

## Why Bun

- **Fast.** Agents run `omw` from their tools all day, so it has to start at once.
- **TypeScript as it is.** No build step, and a plugin is a `.ts` file in a folder.
- **Easy to install.** One command, and `bun i` does the rest.
- **No other dependencies.** Bun's and Node's own APIs cover files, processes and sockets.

## Why one inbox for every agent

When a message may go in is the hard part, so it is written once (`src/omp/extension.ts`). Each agent gets a thin
adapter around it: an extension in omp and Pi, a mod in Claude Code, a second client on Codex's app server. A rule
fixed for one is fixed for all, and a plugin written for one runs in all
([differences](how-it-works.md#claude-code)).
