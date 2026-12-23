# Plugins

There is no central config. An agent starts in the folder it works on, and that folder decides its rules: ohmywired
loads every module in `.agents/omw/plugins/` of the agent's folder and each parent, nearest first, then
`~/.agents/omw/plugins/`, which applies to every agent on the machine wherever it runs. Put a project's plugins in its
root.

A plugin is a `.ts` or `.js` file with an object as default export; every field is optional. The file name is the
plugin's name: lower case letters, digits and `-`. No top-level `await` (the CLI loads plugins synchronously);
otherwise a plugin can import anything. Types are in `src/lib/plugins.ts`, but nothing needs importing. A plugin that
fails to load or exports something else disables ohmywired for the agents under it, with the error: never a partial
config.

Plugins run as you, in every agent under their folder:

- **omp**: everything below, with omp's full API.
- **Pi**: the same, with Pi's API adapted to omp's. Pi runs on Node, so do not use `Bun` or `import.meta.dir` (use
  `import.meta.dirname`).
- **Claude Code and `omw codex`**: everything below. `pi` has the events `agent_start`, `agent_end`,
  `session_compact` and `session_switch`, and `inbox.context()` has what is listed below: all that the examples here use.
- **Plain `codex`**: `groups`, `admit`, `mint` and `prompt` only ([why](how-it-works.md#plain-codex)).

```ts
export default {
  // Rules for groups, by name. A group no plugin names is flat (anyone to anyone) and open (any agent may join).
  groups: {
    business: {
      closed: true,                  // only the owner adds or removes members; members join nothing by themselves
      policy: { unverified: 'refuse', routes: { captain: ['captain', 'worker'], worker: ['captain'] } },
      unverified: 'refuse',          // a shell's message, in a group with no policy: 'deliver' (default) or 'refuse'
      context: 'Text for the system prompt of each member.',
    },
  },

  // As an agent starts in a herdr pane: false keeps it out (no identity, no inbox, never listed). A plugin that throws
  // here leaves that agent without an inbox, and says so; the agent itself runs on.
  async admit(start) { return true; },

  // For an agent minted now (never seen before): its role (its handle's prefix, its role in policies) and first groups.
  mint(start) { return { role: 'worker', groups: ['business'] }; },

  // After its handle and groups on the status line.
  status(agent) { return 'billing'; },

  // Lines for its system prompt, after ohmywired's own.
  prompt(agent) { return ['Your project is the billing rewrite.']; },

  // Runs beside the agent, with omp's extension API (`pi`) and the agent's inbox: register your own handlers there.
  extension(pi, inbox) {
    return {
      // Offered each message sent with data (`omw msg <agent> --data '<json>' "<text>"`) as soon as the inbox reads it,
      // ahead of the others, whatever the agent is doing. Return true for the ones you handle yourself; the others go
      // in under the inbox's rule, as any message. A plugin that throws here says so above the editor.
      take(message) {
        return false;
      },
      // While true, the inbox lets nothing else in: messages wait in the queue. Asked four times a second: keep it cheap.
      holds() {
        return false;
      },
    };
  },
};
```

What the hooks get:

- `start`: `{ harness, folder, env, pane, socket, workspace, spaceLabel() }`: `omp`, `pi`, `claude` or `codex`, its
  starting folder, its environment, its herdr pane, socket and workspace id. `spaceLabel()` asks herdr for the workspace label once, on demand: undefined if herdr
  has no such workspace, throws if herdr does not answer within 5 seconds.
- `agent`: its registry entry: `{ id, handle, role, groups, folder, pane, session, conversation }`.
- `inbox`, for one agent:
  - `agent`: its registry entry.
  - `envelope(message)`: the message in this session's envelope, as the inbox delivers it, its tag naming this plugin
    (`<omw_team_<mark> ...>` for `team.ts`).
  - `context()`: omp's context as of the inbox's last event (`isIdle()`, `abort()`, `compact(instructions)`, `ui`).
  - `free()`: whether the inbox would let a message in now, by its own rule: the agent idle, its input empty or left 10
    minutes, no message sent whose turn has not started, the person not just stopped a turn.
  - `send(message)`: wakes the agent with a message the plugin made, in this session's envelope naming the plugin;
    the next delivery waits for its turn to start.
  - `abort()`: stops the turn in progress. Not counted as the person stopping it, so messages do not wait a minute.
  - `log({ event, text, message? })`: adds a line to the agent's spool log (`log.jsonl`).
- `message`: `{ id, kind, from, fromId, fromGroup, to, at, text, data }`.

A group's rules come from the first plugin that names it, searching from the caller's folder, then from the folders of
the group's members. So a closed group is closed for every agent on the machine, wherever it runs.

## Examples

### Keep a workspace out

Keep a private herdr workspace out of ohmywired, machine-wide (`~/.agents/omw/plugins/private.ts`). An unknown label
also keeps the agent out:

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

## Alongside another inbox extension

`bun i` installs ohmywired's extension even if another inbox extension is installed. Split the omps between them with
`admit`: return false for every omp the other extension serves, and have the other skip the rest, so each omp has
exactly one inbox. A plugin can be a symlink into the repository that owns it; it is loaded from its target.
