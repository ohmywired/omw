# Make it yours

ohmywired works without any settings. Here is what you can change, easiest first.

| I want to | Do this |
|---|---|
| Give my agents fun names | `omw theme cheese` ([themes](#themes)) |
| Rename an agent | `omw rename AgentGeorge Atlas` |
| Choose what new ones are called | [A three-line file](#your-own-names) |
| Have reviewers, leads, testers | [Roles](#roles) |
| Keep projects apart | [Groups](#groups) |
| Show something on the status line | [The status line](#the-status-line) |
| Tell every agent in a project the same thing | [Shared instructions](#shared-instructions) |
| Keep some agents out | [A private workspace](plugins.md#keep-a-workspace-out) |
| Do something else entirely | [Write a plugin](plugins.md) |

## How agents get their names

An agent is named the first time it starts, and keeps that name after a restart, a reboot, or when you resume its
conversation. To change it:

```sh
omw rename AgentGeorge Atlas
```

Or tell the agent "call yourself Atlas", and it runs `omw rename Atlas`. An agent can only rename itself. Messages to its
old name still reach it, and no other agent ever gets either name.

You use the name to talk to it: `omw msg AgentGeorge "..."`. Capitals do not matter, so `omw msg agentgeorge` works too.

Without any settings, a name is `Agent` and one of about 2,000 names: `AgentGeorge`, `AgentWhelk`. Everything below
changes how **new** agents are named.

## Themes

```sh
omw theme            # see them all
omw theme matrix     # new agents are called Neo, Trinity, Morpheus...
omw theme off        # back to AgentGeorge
```

| Theme | | Some of the names |
|---|:-:|---|
| `americans` | 🗽 | Lincoln, Tubman, Twain, Earhart, Ali, Elvis |
| `cheese` | 🧀 | Brie, Gouda, Stilton, Halloumi, Roquefort |
| `coffee` | ☕ | Espresso, Mocha, Cortado, Chemex, Decaf |
| `detectives` | 🔎 | Sherlock, Marple, Columbo, Clouseau, Scooby |
| `dinosaurs` | 🦕 | Rex, Raptor, Stego, Bronto, Compy |
| `hackers` | 💻 | Zero-Cool, Acid-Burn, Segfault, Sudo, Kernel-Panic |
| `matrix` | 💊 | Neo, Trinity, Red-Pill, White-Rabbit, Deja-Vu |
| `myths` | 🐉 | Athena, Loki, Anansi, Baba-Yaga, Gilgamesh |
| `pirates` | 🦜 | Blackbeard, Bonny, Calico-Jack, Keelhaul, Doubloon |
| `robots` | 🤖 | Marvin, Bender, Sprocket, Beep, Tin-Man |
| `scientists` | 🔬 | Curie, Einstein, Turing, Hopper, Ramanujan |
| `space` | 🚀 | Voyager, Hubble, Europa, Quasar, Cosmo |
| `wizards` | 🧙 | Merlin, Gandalf, Rincewind, Hermione, Yennefer |

Each has about 40 names. When they are all taken, the next agents are `Neo2`, `Trinity2` and so on. The icon goes on the
agent's status line.

Missing one? A theme is a list of names in `src/lib/themes.ts`, and we like
[pull requests](https://github.com/ohmywired/omw/blob/main/CONTRIBUTING.md).

## Your own names

Save this as `~/.agents/omw/plugins/names.ts`, and every new agent on your machine gets one of these:

```ts
export default {
  mint: () => ({ names: ['Frodo', 'Sam', 'Merry', 'Pippin'], icon: '💍' }),
};
```

Put the same kind of file in a project instead, as `.agents/omw/plugins/names.ts`, and only agents you start there use
it. That is handy for names that say what an agent works on. With this one they are `ShopApi`, `ShopApi2`:

```ts
export default {
  mint: () => ({ names: ['ShopApi'] }),
};
```

A project can also have a theme of its own: `mint: () => ({ theme: 'pirates' })`. A project's choice wins over the one for
your whole machine.

Names can have letters, digits and `-`, and start with a letter.

## Roles

A role is what an agent is for. It becomes the first half of its name:

```sh
omw role reviewer AgentGeorge     # now called ReviewerGeorge
omw role none ReviewerGeorge      # and back
```

An agent can set its own with `omw role reviewer`, except in a group whose rules go by role: there, only you can.

To give a role to every new agent in a project, put this in a plugin:

```ts
export default {
  mint: () => ({ role: 'reviewer' }),   // ReviewerGeorge, ReviewerWhelk
};
```

Use any word you like. A role can also decide who may message whom. Here, workers can only message a lead:

```ts
export default {
  groups: {
    atlas: { policy: { unverified: 'deliver', routes: { lead: ['lead', 'worker'], worker: ['lead'] } } },
  },
  mint: () => ({ role: 'worker', groups: ['atlas'] }),
};
```

An agent you named yourself, or through a theme, can have a role too. Its name just does not show it.

## Groups

Until you make a group, every agent can message every other. To keep a project apart, tell its agents to join a group, or
add them yourself. From then on, only agents that share a group can message each other:

```sh
omw join atlas AgentGeorge
omw groups                    # every group, and who may join
```

Agents that joined no group are together in one called `personal`.

To do that for every agent you start in a project, and keep the others out, use
[the plugin at the top of the plugins page](plugins.md).

## The status line

Every agent shows who it is, at the bottom of its window
([some limitations apply to Codex](how-it-works.md#codex-limitations)):

```text
🧀 Brie · shop · ✉ from Gouda
```

| Part | What it tells you |
|---|---|
| `🧀 Brie` | Its icon and its name, for `omw msg` |
| `shop` | The groups it is in. Not shown until you use [groups](#groups) |
| `✉ from Gouda` | Whose message it is working on now. Gone when it is done |
| `✉ 2 waiting` | Messages that wait, because you pressed Esc or the agent is not ready for them |

When messages wait because you are typing, a line by your input says so, and who they are from.

To add something of your own, return it from `status`. This one shows the name of the project's folder:

```ts
export default {
  status: (agent) => agent.folder.split('/').at(-1),
};
```

## Shared instructions

Give everyone in a group the same background. It goes into each agent's instructions:

```ts
export default {
  groups: {
    atlas: { context: 'We are rewriting billing. The specs are in docs/specs. Ship on Friday.' },
  },
};
```

For agents of one project, whatever their group, use `prompt: () => ['Run the tests before you say you are done.']`.

## In herdr

ohmywired is also a herdr plugin. It adds two popups: who is here, and the recent messages.

```sh
herdr plugin install ohmywired/omw
```

Give each a key in `~/.config/herdr/config.toml`, then run `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+a"
type = "plugin_action"
command = "ohmywired.omw.agents"

[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "ohmywired.omw.inbox"
```

With herdr's usual prefix, that is `ctrl+b`, then `a` or `m`.

## After a change

Agents read these files when they start, so restart the ones that are running. `omw groups`, run in the project, tells
you if something is wrong with a file.
