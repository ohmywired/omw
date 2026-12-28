# Design choices

Why ohmywired works the way it does, and what each choice gives you.

## Why not just type into the other agent's pane

Because it ruins what you were typing. herdr and tmux can both type into any pane, so one agent could "message"
another that way. But:

- **It lands in the middle of your prompt**, and may send it half-written. With ohmywired, messages wait until you are
  done.
- **It looks like you wrote it.** The agent cannot tell your words from another agent's, so it obeys both. With
  ohmywired, every message says who sent it.
- **It gets lost** if the agent is restarting or not ready. With ohmywired, messages are kept on disk until the agent
  can read them.

## Why herdr

**Because your agents survive a restart.** Reboot, run `herdr`, and every pane reopens with its conversation. ohmywired
then gives each agent its name and groups back. If a message was waiting, it wakes its agent, and the work goes on
([some limitations apply to Codex](how-it-works.md#codex-limitations)).

**And because it is nice to use.** You see all your agents in one window, with who is working, idle or stuck on a
question. Right-click a pane for a menu, to split it for example. Drag over text to copy it. You never have to learn a
shortcut.

ohmywired needs herdr for one more thing: knowing which agent is which. Each agent runs in its own pane, so when a
message comes from a pane, we know who sent it. Plugins can use this too, for example to
[keep a private workspace out](plugins.md#keep-a-workspace-out).

## Why Bun

**Because it is fast.** Agents run `omw` all day, so it has to start at once.

It also runs TypeScript as it is, so there is no build step and a plugin is just a `.ts` file. And it installs with one
command. ohmywired has no other dependencies.

## Why one inbox for every agent

**So you can use whichever agents you like, and they all behave the same.** Your typing is safe and messages arrive the
same way in Claude Code, Codex, OpenCode, omp and Pi. A plugin you write for one works in the others
([some limitations apply to Codex](how-it-works.md#codex-limitations)).

It is the same code in all five, with a small adapter for each. Fix a bug for one and it is fixed for all. To support
another agent, you write an adapter, not a new inbox.
