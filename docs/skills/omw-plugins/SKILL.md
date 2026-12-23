---
name: omw-plugins
description: Writing an ohmywired plugin (a file in .agents/omw/plugins/). Covers closed groups, roles and who may message whom, context for a group's agents, keeping agents out of a herdr workspace, or code that runs in each agent's omp. Use it when the owner asks you to set up rules for a group, a project or a folder of agents.
---

# Writing an ohmywired plugin

Rules come from plugins: `.ts` or `.js` files in `.agents/omw/plugins/` of an agent's starting folder and each parent,
plus `~/.agents/omw/plugins/` for every agent on the machine. Full reference: `docs/plugins.md` in the ohmywired
checkout (its path is in the comment at the top of this skill).

## The shape

```ts
export default {
  groups: { '<group>': { closed?, policy?, unverified?, context? } },
  admit(start) {},      // false keeps an omp out: no identity, no inbox
  mint(start) {},       // a new agent's role, first groups, and and its name: { role?, groups?, names?, icon?, theme? }
  status(agent) {},     // text after the handle on its status line
  prompt(agent) {},     // lines for its system prompt
  extension(pi, inbox) {}, // code in its omp; may return { take, holds }
};
```

Every part is optional. Put only what the owner asked for.

## Rules that keep it working

- **The file name is the plugin's name**: lower case letters, digits and `-` (`rules.ts`, `my-team.ts`). It shows in
  the envelope of what the plugin sends (`<omw_my-team_<mark> ...>`). Another name does not load.
- **No top-level `await`**: the `omw` command loads plugins synchronously.
- **A plugin that fails to load stops ohmywired for every agent below its folder**, and says why. Run `omw groups` from
  that folder after each change: it loads the plugins and prints their rules, or the error.
- **Group names** are lower case letters, digits, `-` and `_`, starting with a letter.
- **`holds()` runs four times a second** in the agent: read a variable, never a file.
- **Agents load plugins when they start.** Tell the owner to restart the agents concerned (`omp --resume` keeps the
  conversation and the identity).

## Recipes

A project's agents in a closed group, only the owner moving them (in the project's root, `.agents/omw/plugins/team.ts`):

```ts
export default {
  groups: { atlas: { closed: true, context: 'Atlas: the billing rewrite. Specs in docs/specs/.' } },
  mint() {
    return { groups: ['atlas'] };
  },
};
```

Roles, and who may message whom (a lead reaches everyone, workers only the lead; nobody takes a shell's message):

```ts
export default {
  groups: {
    atlas: {
      closed: true,
      policy: { unverified: 'refuse', routes: { lead: ['lead', 'worker'], worker: ['lead'] } },
    },
  },
  mint(start) {
    return { role: start.folder.endsWith('/atlas') ? 'lead' : 'worker', groups: ['atlas'] };
  },
};
```

The role becomes the handle's prefix (`LeadGeorge`, `WorkerAda`).

Closing a group whose agents already exist needs only the rule, without `mint` (`mint` acts only on agents not yet
given an identity): `export default { groups: { atlas: { closed: true } } };`. The rule applies wherever one of the
group's agents works, so one file in one member's folder is enough.

Keep a private herdr workspace out, machine-wide (`~/.agents/omw/plugins/private.ts`). An unknown label also keeps
the agent out:

```ts
export default {
  async admit(start) {
    const label = await start.spaceLabel();
    return label !== undefined && label !== 'private';
  },
};
```

## Checking it

1. `omw groups` from the folder: the group and its rules (`closed`, `policy`, `context`).
2. After the agents restart, `omw agents` from one of them: who is in the group.
3. `omw msg` between two of them: delivered, or refused with the rule that refused it.
4. For a closed group, ask agents to try (run by an agent, these must fail): an outsider's `omw join atlas`, a
   member's `omw leave atlas`, a member's `omw join` of another group. Then, from the owner's own shell, these must
   work: `omw join atlas <agent>` and `omw leave atlas <agent>`.
