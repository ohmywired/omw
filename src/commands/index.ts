import type { Command } from '../lib/command.ts';
import { agents } from './agents.ts';
import { bridge } from './bridge.ts';
import { codex } from './codex.ts';
import { draft } from './draft.ts';
import { groups } from './groups.ts';
import { hook } from './hook.ts';
import { inbox } from './inbox.ts';
import { installCommand, uninstallCommand } from './install.ts';
import { joinCommand } from './join.ts';
import { leave } from './leave.ts';
import { msg } from './msg.ts';
import { rename } from './rename.ts';
import { role } from './role.ts';
import { theme } from './theme.ts';

export const COMMANDS: Command[] = [msg, agents, inbox, rename, role, groups, joinCommand, leave, theme, draft, codex, installCommand, uninstallCommand, hook, bridge];
