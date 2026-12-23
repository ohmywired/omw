import { createInterface } from 'node:readline';
import { createBridge, type Bridge, type Remote } from '../lib/bridge.ts';

/** What the mod (mod/hooks/register.js) says, a line of JSON each. */
type FromMod =
  | { is: 'start'; pid: number; conversation: string }
  | { is: 'opened'; conversation: string }
  | { is: 'turn'; on: boolean; stopped?: boolean }
  | { is: 'typed'; text: string }
  | { is: 'edited'; text: string }
  | { is: 'compacted'; tokensBefore?: number }
  | { is: 'answer'; id: number; error?: string }
  | { is: 'end' };

/** The inbox for one Claude Code, which its mod starts and talks to over stdin and stdout. Runs as long as the session. */
export async function runBridge(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
  let sequence = 0;
  const asked = new Map<number, PromiseWithResolvers<void>>();
  const order = (what: object) => void output.write(`${JSON.stringify(what)}\n`);
  /** An order the mod answers once done. */
  const request = (what: object): Promise<void> => {
    const id = ++sequence;
    const answer = Promise.withResolvers<void>();
    asked.set(id, answer);
    order({ ...what, id });
    return answer.promise;
  };
  const remote: Remote = {
    submit: (text, aside) => request({ do: 'submit', text, aside }),
    abort: () => request({ do: 'abort' }),
    compact: (instructions) => request({ do: 'compact', instructions }),
    fill: (text) => order({ do: 'fill', text }),
    status: (text) => order({ do: 'status', text }),
    line: (text) => order({ do: 'line', text }),
    notify: (text) => order({ do: 'notify', text }),
    instruct: (text) => order({ do: 'instruct', text }),
  };

  let bridge: Bridge | undefined;
  for await (const line of createInterface({ input })) {
    const said = JSON.parse(line) as FromMod;
    if (said.is === 'start') {
      bridge = createBridge({ harness: 'claude', remote, pid: said.pid, conversation: said.conversation, folder: process.cwd() });
      // Not awaited: what the session does meanwhile is read as it happens.
      void bridge.start().then((isAgent) => {
        // No agent (outside herdr, kept out by a plugin): nothing to do here.
        if (!isAgent) process.exit(0);
      });
      continue;
    }
    if (said.is === 'answer') {
      const answer = asked.get(said.id);
      asked.delete(said.id);
      if (said.error === undefined) answer?.resolve();
      else answer?.reject(new Error(said.error));
      continue;
    }
    if (!bridge) continue;
    if (said.is === 'turn') await (said.on ? bridge.turnStarted() : bridge.turnEnded(said.stopped ?? false));
    else if (said.is === 'typed') await bridge.typed(said.text);
    else if (said.is === 'edited') bridge.edited(said.text);
    else if (said.is === 'compacted') await bridge.compacted(said.tokensBefore);
    else if (said.is === 'opened') await bridge.opened(said.conversation);
    else break;
  }
  // The session ended, or Claude Code did.
  await bridge?.stop();
}
