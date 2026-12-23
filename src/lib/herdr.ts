import { execFile } from 'node:child_process';

/**
 * Herdr, the terminal workspace manager the agents run in. Each pane gets its session's socket (HERDR_SOCKET_PATH),
 * its pane id (HERDR_PANE_ID) and its space (HERDR_WORKSPACE_ID); pane ids are only unique within one session.
 */

/** The herdr session a socket serves, from where herdr keeps it: `sessions/<name>/herdr.sock`, else the default one. */
export function sessionOfSocketPath(socket: string): string {
  return /[\\/]sessions[\\/]([^\\/]+)[\\/]herdr\.sock$/.exec(socket)?.[1] ?? 'default';
}

/** How long herdr has to answer. */
const HERDR_MS = 5_000;

/** What `herdr <args>` prints, asked of the session behind `socket`. */
function herdr(socket: string, ...args: string[]): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const options = { env: { ...process.env, HERDR_SOCKET_PATH: socket }, timeout: HERDR_MS, windowsHide: true };
  const name = `herdr ${args[0]} ${args[1]}`;
  execFile('herdr', args, options, (error, stdout, stderr) => {
    if (!error) resolve(stdout);
    else if (error.killed) reject(new Error(`${name} did not answer in ${HERDR_MS / 1000} s.`));
    else reject(new Error(`${name} failed: ${stderr.trim() || error.message}`));
  });
  return promise;
}

/** What a pane shows now, with its ANSI styles. */
export function paneScreen(socket: string, pane: string): Promise<string> {
  return herdr(socket, 'pane', 'read', pane, '--source', 'visible', '--format', 'ansi');
}

/**
 * The label of a herdr space (`w3`), asked of the session behind `socket`; undefined when herdr knows no such space.
 * Throws when herdr fails or does not answer in HERDR_MS.
 */
export async function workspaceLabel(socket: string, workspace: string): Promise<string | undefined> {
  const { result } = JSON.parse(await herdr(socket, 'workspace', 'list')) as { result: { workspaces: { workspace_id: string; label: string }[] } };
  return result.workspaces.find((candidate) => candidate.workspace_id === workspace)?.label;
}
