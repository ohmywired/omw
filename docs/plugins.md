# Plugins

A plugin is one `.ts` file that changes how ohmywired treats your agents. It can decide who may message whom, keep some
agents out, or run your own code beside them.

Here is a whole one. Save it in your project as `.agents/omw/plugins/team.ts`:

```ts
export default {
  // Agents you start in this project are put in the group atlas.
  mint: () => ({ groups: ['atlas'] }),
  // Other agents cannot join it by themselves.
  groups: { atlas: { closed: true } },
};
```

Run `omw groups` in the project. It lists the group as closed, or tells you what is wrong with the file. From now on,
new agents in this project can only message each other.

Agents you already had keep their groups. Add one yourself with `omw join atlas AgentGeorge`. Agents read plugins when
they start, so restart the ones that are running.

## Where to put it

| Folder | Applies to |
|---|---|
| `.agents/omw/plugins/` in a project | Agents you start in that project, or in any folder inside it |
| `~/.agents/omw/plugins/` | Every agent on your machine |

If two plugins set rules for the same group, the one closest to the agent's folder wins. You can also keep the file
somewhere else and put a symlink here.

## Before you write one

- **Name the file** with lower case letters, digits and `-`. That name is the plugin's name.
- **Do not use `await` outside a function.** The `omw` command cannot load such a file.
- **If a plugin is broken, its agents get no inbox** until you fix it, and they tell you why.
- **It runs as you**, with your permissions, like any script. Only add plugins you trust.

What runs depends on the agent:

- **omp**: everything on this page, and all of omp's extension API.
- **Pi**: the same, but in Node. Do not use `Bun`, and write `import.meta.dirname` for `import.meta.dir`.
- **Claude Code and `omw codex`**: everything on this page. `pi` has only the events `agent_start`, `agent_end`,
  `session_compact` and `session_switch`, which is enough for the examples below
  ([some limitations apply to Codex](how-it-works.md#codex-limitations)).

## Everything a plugin can do

Use only the parts you need. The types are in `src/lib/plugins.ts`.

```ts
export default {
  // Rules for groups, by name. Without rules, any agent can join a group and message everyone in it.
  groups: {
    business: {
      closed: true,                  // only you add or remove members, and members cannot join other groups
      policy: { unverified: 'refuse', routes: { captain: ['captain', 'worker'], worker: ['captain'] } },
      unverified: 'refuse',          // a shell's message, in a group with no policy: 'deliver' (default) or 'refuse'
      context: 'Text for the system prompt of each member.',
    },
  },

  // Return false to keep a starting agent out: no name, no inbox, never listed.
  async admit(start) { return true; },

  // For a new agent, once: its role and its first groups. It can also choose the name: see the first example below.
  mint(start) { return { role: 'worker', groups: ['business'] }; },

  // Text shown after its name on the status line.
  status(agent) { return 'billing'; },

  // Lines to add to its system prompt.
  prompt(agent) { return ['Your project is the billing rewrite.']; },

  // Your own code, running beside the agent. `pi` is omp's extension API; `inbox` is described below.
  extension(pi, inbox) {
    return {
      // Called for each message sent with data (`omw msg <agent> --data '<json>' "<text>"`), before the agent sees it.
      // Return true if you handled it. Return false and it is delivered as usual.
      take(message) {
        return false;
      },
      // Return true to make all other messages wait. Called four times a second, so keep it fast.
      holds() {
        return false;
      },
    };
  },
};
```

### `start`: the agent that is starting

| Field | What it is |
|---|---|
| `harness` | `omp`, `pi`, `claude` or `codex` |
| `folder`, `env` | Where it was started, and its environment variables |
| `pane`, `socket`, `workspace` | The herdr pane, socket and workspace ID it runs in |
| `spaceLabel()` | The workspace's name in herdr, or `undefined` if it has none. Asks herdr, so `await` it |

### `agent`: an agent ohmywired knows

`{ id, handle, role, groups, folder, pane, session, conversation }`. The `handle` is its name, such as `AgentGeorge`.

### `inbox`: what your `extension` code can do

| Call | What it does |
|---|---|
| `inbox.agent` | The agent it runs beside |
| `inbox.free()` | Is now a good time for a message? No while the agent works, while the person is typing, or right after Esc |
| `inbox.send(message)` | Gives the agent a message and wakes it. Check `free()` first |
| `inbox.abort()` | Stops what the agent is doing |
| `inbox.context()` | The agent now: `isIdle()`, `abort()`, `compact(instructions)` and `ui` |
| `inbox.envelope(message)` | The message as the agent will see it, in an envelope that names your plugin |
| `inbox.log({ event, text })` | Writes a line to the agent's `log.jsonl`, to see later what your plugin did |

A `message` is `{ id, kind, from, fromId, fromGroup, to, at, text, data }`.

### Rules of a group

A group's rules hold everywhere, not just in the folder of the plugin: once a group with members is closed, no agent on
the machine can join it by itself.

## Examples

### Choose your agents' names

New agents are called `AgentGeorge`, `AgentWhelk` and so on. For something more fun, pick a theme. No plugin needed:

```sh
omw theme           # lists them: cheese, coffee, detectives, dinosaurs, myths, pirates, robots, space, wizards
omw theme cheese    # new agents are called Brie, Gouda, Stilton..., with 🧀 on their status line
omw theme off       # plain names again
```

To choose names yourself, return them from `mint`:

| `mint` returns | The agent is called |
|---|---|
| nothing | `AgentGeorge` |
| `{ role: 'reviewer' }` | `ReviewerGeorge` |
| `{ theme: 'cheese' }` | `Brie`, with 🧀 |
| `{ names: ['Frodo', 'Sam'], icon: '🧙' }` | `Frodo`, with 🧙 |

For example, save this in a project as `.agents/omw/plugins/names.ts`, and the first agent you start there is `ShopApi`,
the next one `ShopApi2`:

```ts
export default {
  mint: () => ({ names: ['ShopApi'] }),
};
```

- **A role is more than a name.** A group's `policy` can say which roles may message which. If you give names too, the
  agent keeps the role, but its name does not show it.
- **A project's names win** over the theme you picked.
- **Names** can have letters, digits and `-`, and start with a letter.
- **Agents that already have a name keep it.**

### Keep a workspace out

Agents in the herdr workspace called `private` get no inbox, and no other agent sees them. Save it as
`~/.agents/omw/plugins/private.ts`. If herdr does not say which workspace it is, the agent is kept out too:

```ts
export default {
  async admit(start) {
    const label = await start.spaceLabel();
    return label !== undefined && label !== 'private';
  },
};
```

### Compact an agent on request

An agent's context is nearly full. Telling it "compact when you are full" in a prompt works when the model remembers.
Here a routine decides when, and a plugin runs the same steps every time: stop the turn, ask for a handoff, compact
once the handoff is written, then resume from it. The model only writes the handoff.

The routine (a cron job, or a script watching token counts) sends a message with data:

```sh
omw msg AgentGeorge --automation compactor --data '{"compact":"/home/me/atlas/HANDOFF.md"}' \
  "Your context is nearly full. Write /home/me/atlas/HANDOFF.md: the task, what is done, what is next, the files that matter."
```

The plugin (`compact.ts`) takes it before the agent sees it, whatever the agent is doing:

```ts
import { statSync } from 'node:fs';

export default {
  extension(pi, inbox) {
    // The request underway: its handoff file, and where it is. waiting -> asked -> writing -> written -> resume.
    let job = null;

    pi.on('agent_start', () => {
      if (job?.step === 'asked') job.step = 'writing';
    });
    pi.on('agent_end', () => {
      if (job?.step === 'writing') job.step = 'written';
    });

    setInterval(async () => {
      if (!job) return;
      const { request, handoff } = job;
      // The interrupted turn is over and the input is free: ask for the handoff.
      if (job.step === 'waiting' && inbox.free()) {
        inbox.send(request);
        job.step = 'asked';
      }
      // The handoff turn is over: compact if the file was written since the request.
      if (job.step === 'written' && inbox.context().isIdle()) {
        job.step = 'compacting';
        if (!(statSync(handoff, { throwIfNoEntry: false })?.mtimeMs > Date.parse(request.at))) {
          inbox.log({ event: 'compact: no handoff', text: handoff, message: request.id });
          job = null;
          return;
        }
        try {
          await inbox.context().compact(`The state of the work is in ${handoff}. Keep only what it does not cover.`);
          job.step = 'resume';
        } catch (error) {
          inbox.log({ event: 'compact: failed', text: String(error), message: request.id });
          job = null;
        }
      }
      if (job?.step === 'resume' && inbox.free()) {
        const text = `Your conversation was compacted. Read ${handoff} and carry on.`;
        inbox.send({ ...request, id: `${request.id}-resume`, at: new Date().toISOString(), text, data: undefined });
        job = null;
      }
    }, 500).unref();

    return {
      take(message) {
        const handoff = message.kind === 'automation' ? message.data?.compact : undefined;
        if (typeof handoff !== 'string') return false;
        if (job) return true; // one at a time: a request while another runs is dropped
        job = { request: message, handoff, step: 'waiting' };
        if (!inbox.context().isIdle()) inbox.abort();
        return true;
      },
      // No other message goes in until the agent has resumed.
      holds: () => job !== null,
    };
  },
};
```

The agent sees the request as `<omw_compact_<mark> kind="automation" from="compactor" ...>`, then the resume message
in the same envelope. Each step it skips (no handoff written, compaction failed) is a line in the agent's `log.jsonl`.
From a script, queue the request with `queueAutomation(agent, routine, text, data, plugin)` from `src/lib/spool.ts`,
and cancel it before an omp takes it with `withdraw(agent, id)`.

### Interrupt an agent

A routine stops the current turn and hands in a new instruction once it has stopped, ahead of any other message:

```sh
omw msg AgentGeorge --automation nightly --data '{"interrupt":true}' "Stop. The build is red: fix it first."
```

and the plugin (`interrupt.ts`) takes it immediately:

```ts
let pending = null;
export default {
  extension(pi, inbox) {
    // Deliver once the inbox would accept a message: turn stopped, input free.
    setInterval(() => {
      if (!pending || !inbox.free()) return;
      inbox.send(pending);
      pending = null;
    }, 500).unref();
    return {
      take(message) {
        if (message.data?.interrupt !== true) return false;
        pending = message;
        inbox.abort();
        inbox.log({ event: 'interrupted', text: message.text, message: message.id });
        return true;
      },
      // Hold everything else until it is delivered.
      holds: () => pending !== null,
    };
  },
};
```

The agent sees `<omw_interrupt_<mark> kind="automation" from="nightly" ...>`.
