/**
 * The Claude Code side of the inbox: a mod, which Claude Code runs without Node or Bun. It starts the inbox beside it
 * (bridge.ts, one process per session) and passes on what happens in the session and what the inbox asks for, a line of
 * JSON each. `claude plugin validate` requires each call spelled out as `$.noun.method(...)`.
 */

/** The inbox's command line, put here by install. */
const COMMAND = ['__COMMAND__']

/** The inbox's process, while it runs. */
let token
/** The running turn of the main conversation. */
let turn
/** The agent's instructions; undefined until the inbox has said. */
let instructions
/** The instructions the conversation holds; undefined when it holds none, null when it holds another session's. */
let held
/** The message they came in with, and how many like it stood there: with fewer, a rewind took them out. None until a turn takes them in. */
let anchor
/** What instruct() still has to do: one at a time, in order. */
let giving = Promise.resolve()
/** The conversation's file, as last told. */
let conversation
/** Beside the prompt: who the agent is. */
let status
const { promise: ready, resolve: isReady } = Promise.withResolvers()

/** How long a turn waits for the inbox to say who the agent is. */
const READY_MS = 5000

async function tell($, message) {
  if (token) await $.process.send({ token, text: `${JSON.stringify(message)}\n` }).catch(() => {})
}

async function append($, text) {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

const same = (one, other) => one.role === other.role && one.text === other.text

async function noteAnchor($) {
  const messages = await $.session.messages()
  const message = messages.at(-1)
  anchor = message && { message, count: messages.filter((other) => same(other, message)).length }
}

async function give($) {
  // One that holds none gets them as its next turn starts: an empty one stays empty until then.
  if (!instructions || held === instructions || (held === undefined && !turn)) return
  await append($, instructions)
  held = instructions
  anchor = undefined
  if (turn) await noteAnchor($)
}

/**
 * Gives the conversation the present instructions, with its next request, unless it holds them. Appended rather than
 * added by a `prompt.context` hook: on Team and Enterprise accounts, and where an administrator manages Claude Code, its
 * built-in security plugin skips that hook.
 */
function instruct($) {
  giving = giving
    .then(() => give($))
    .catch((error) => $.ui.toast(`could not tell the agent who it is: ${error?.message ?? error}`, { timeoutMs: 15000 }))
  return giving
}

/**
 * Tells what the input box holds once something was sent: text pasted and sent at once empties it without a
 * prompt.change. Read, not assumed: the person may be typing again.
 */
async function tellBox($) {
  await tell($, { is: 'edited', text: (await $.prompt.read()).text })
}

/** Another conversation is open: /clear and /resume say so only by ending the last one. */
async function noteConversation($) {
  const { transcriptPath } = await $.session.info()
  if (transcriptPath === conversation) return
  conversation = transcriptPath
  await tell($, { is: 'opened', conversation })
}

async function perform($, order) {
  switch (order.do) {
    case 'submit': {
      // Read with the next request, whenever that is: it never starts one.
      if (order.notice) return append($, order.text)
      const result = await $.prompt.submit({ text: order.text, wait: !order.aside })
      if (result.drop) throw new Error(result.drop)
      return
    }
    case 'abort':
      if (turn) await $.turn.abort({ turnId: turn })
      return
    case 'compact': {
      const result = await $.session.compact({ instructions: order.instructions })
      if (result.skip) throw new Error(result.skip)
      return
    }
    case 'compacted':
      held = undefined
      await instruct($)
      return
    case 'fill':
      await $.prompt.fill({ text: order.text })
      return
    case 'status':
      status = order.text
      $.ui.invalidate('ui.render')
      return
    case 'line':
      $.ui.status(order.text)
      return
    case 'notify':
      $.ui.toast(order.text, { timeoutMs: 15000 })
      return
    case 'instruct':
      instructions = order.text
      isReady()
      await instruct($)
  }
}

async function obey($, line) {
  const order = JSON.parse(line)
  let error
  try {
    await perform($, order)
  } catch (failure) {
    error = String(failure?.message ?? failure)
  }
  if (order.id !== undefined) await tell($, { is: 'answer', id: order.id, error })
}

/** Runs the inbox for as long as the session. */
async function run($) {
  const env = await $.process.hookEnv()
  conversation = (await $.session.info()).transcriptPath
  // A resumed conversation holds the instructions of the session before.
  if ((await $.session.turns()) > 0) held = null
  token = (await $.process.open({ argv: COMMAND, env })).token
  await tell($, { is: 'start', pid: Number(env.CLAUDE_PID), conversation })
  await tellBox($)
  let rest = ''
  let errors = ''
  for (;;) {
    const piece = await $.process.read({ token })
    if (piece.exit) {
      token = undefined
      isReady()
      if (piece.exit.code) $.ui.toast(errors.trim().split('\n').at(-1) || `the inbox ended (exit ${piece.exit.code})`, { timeoutMs: 15000 })
      return
    }
    if (piece.stream === 'stderr') {
      errors = (errors + piece.text).slice(-2000)
      continue
    }
    const lines = (rest + piece.text).split('\n')
    rest = lines.pop()
    for (const line of lines) void obey($, line)
  }
}

export function register(on) {
  on('session.start', async ($, event, next) => {
    const started = await next(event)
    // Not `claude -p`, nor the SDK: nobody is at the prompt. A reload of the mod starts over in the same session.
    if (event.isInteractive) void run($).catch((error) => $.ui.toast(String(error?.message ?? error), { timeoutMs: 15000 }))
    else isReady()
    return started
  })
  on('session.end', async ($, event, next) => {
    const ended = await next(event)
    if (event.reason === 'clear' || event.reason === 'resume') {
      held = event.reason === 'clear' ? undefined : null
      $.clock.after(500, () => void noteConversation($))
    } else {
      await tell($, { is: 'end' })
    }
    return ended
  })
  // A rewind loads the messages that stay, /resume another conversation's. The instructions go in here: given as the next
  // turn starts, they would miss its first request.
  on('session.load', async ($, event, next) => {
    const loaded = await next(event)
    if (held !== undefined && anchor) {
      const messages = await $.session.messages()
      if (messages.filter((message) => same(message, anchor.message)).length < anchor.count) held = null
    }
    if (held === null) await instruct($)
    return loaded
  }).catch(($, event, next) => next(event))
  on('turn.start', async ($, event, next) => {
    if (event.agentId === undefined) {
      turn = event.turnId
      await tell($, { is: 'turn', on: true })
      await Promise.race([ready, $.clock.sleep(READY_MS)])
      await instruct($)
      if (held && !anchor) await noteAnchor($)
    }
    return next(event)
  })
  on('turn.complete', async ($, event, next) => {
    if (event.agentId === undefined) {
      turn = undefined
      await tell($, { is: 'turn', on: false, stopped: event.isAborted })
    }
    return next(event)
  })
  on('prompt.submit', async ($, event, next) => {
    if (event.origin?.kind !== 'composer') return next(event)
    await noteConversation($)
    await tell($, { is: 'typed', text: event.text })
    const sent = await next(event)
    await tellBox($)
    return sent
  }).catch(($, event, next) => next(event))
  on('command.run', async ($, event, next) => {
    // Not once it is done: /compact takes a while.
    $.clock.after(200, () => void tellBox($))
    return next(event)
  }).catch(($, event, next) => next(event))
  // What the person types; the hook after it hears every other change (a recalled prompt, a clear).
  on('prompt.edit', async ($, event, next) => {
    const box = await next(event)
    void tell($, { is: 'edited', text: box.text })
    return box
  }).catch(($, event, next) => next(event))
  on('prompt.change', async ($, event, next) => {
    void tell($, { is: 'edited', text: event.text })
    return next(event)
  })
  on('ui.render', { component: 'BesidePrompt' }, async ($, event, next) => {
    if (!status) return next(event)
    // In a narrow pane its groups go first, then whose message it works on; its name stays.
    const parts = status.split(' · ')
    const mail = parts.length > 1 && parts.at(-1).startsWith('✉') ? [`${parts[0]} · ${parts.at(-1)}`] : []
    const fits = [status, ...mail, parts[0]].find((text) => text.length <= event.props.maxColumns)
    if (!fits) return next(event)
    const { Text } = $.ui.resolve(event)
    return Text({ dimColor: true, children: [fits] })
  })
}
