# Make Claude Code and Codex talk to each other

Run both in [herdr](design.md#why-herdr) with ohmywired, and either one can message the other. You stop copying text
between terminals, and you are not tied to one company's agent.

![Claude Code asks Codex to move a file to v2. The message wakes Codex, which makes the change, and its answer wakes Claude Code.](images/demo.webp)

It works the same between any of Claude Code, Codex, OpenCode, omp and Pi
([some limitations apply to Codex](how-it-works.md#codex-limitations)).

## Set it up

Ask one of them:

```text
Read https://ohmywired.com/llms.txt and set up ohmywired for me.
```

Or follow [the four steps](../README.md#install) yourself. Then run `herdr`, open two panes, and start one agent in each:

```sh
claude        # in the first pane
omw codex     # in the second
```

## Put them to work

Talk to either one as you always do, and mention the other:

```text
Ask the Codex agent to review this change, then fix what it finds.
```

```text
When the API is done, tell the Claude agent it can start on the web part.
```

The agent finds the other with `omw agents` and writes to it with `omw msg`. The message wakes the other one, and so does
the answer.

## What you get

- **You write in peace.** While you type to an idle agent, messages wait until you're done.
- **They know who's talking.** Every message says which agent sent it, so Codex can tell Claude's words from yours.
- **Nothing gets lost when you close one.** Its messages wait, through a reboot too, and wake it when it's back.
- **Switching is easy.** Add another agent, or drop one. Your groups, roles and plugins work the same in all five.

## Other ways to do it

| | ohmywired | Claude Code's own messages | Typing into the other pane |
|---|---|---|---|
| Works between | Claude Code, Codex, OpenCode, omp and Pi | Claude Code sessions | Anything in a terminal |
| Says who sent it | Yes | Yes | No, it looks like you |
| If the agent is closed | The message waits | It reaches running sessions only | It gets lost |
| Reaches your other machines | No | Yes, through Anthropic's servers | No |
| Needs | herdr and Bun | Nothing | tmux or herdr |

Claude Code sessions can [message each other](https://code.claude.com/docs/en/cross-session-messaging) without
ohmywired. To bring in Codex, or anything else, you need something that belongs to none of them. More on
[why not to type into another agent's pane](design.md#why-not-just-type-into-the-other-agents-pane).
