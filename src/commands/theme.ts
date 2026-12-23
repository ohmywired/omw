import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Command } from '../lib/command.ts';
import { NAME } from '../lib/name.ts';
import { homeDir, tilde } from '../lib/paths.ts';
import { PLUGIN_DIR } from '../lib/plugins.ts';
import { THEMES } from '../lib/themes.ts';

const MARK = `written by ${NAME} theme`;
const OFF = 'off';

/** The plugin that gives every new agent on the machine a theme: this command writes it, and takes it away. */
export const themeFile = () => join(homeDir(), PLUGIN_DIR, 'theme.ts');

/** Whose file is there: this command's, one of the person's own (never touched), or none. */
function whose(): 'ours' | 'theirs' | 'none' {
  const file = themeFile();
  if (!existsSync(file)) return 'none';
  return readFileSync(file, 'utf8').includes(MARK) ? 'ours' : 'theirs';
}

const pluginText = (theme: string) => `// ${MARK}. "${NAME} theme ${OFF}" removes it.\nexport default { mint: () => ({ theme: '${theme}' }) };\n`;

/** Takes the theme away; false when this command has set none. */
export function removeTheme(): boolean {
  if (whose() !== 'ours') return false;
  rmSync(themeFile());
  return true;
}

export const theme: Command = {
  name: 'theme',
  summary: 'Names your new agents after a theme (cheese, space, pirates...), with its icon on their status line; without one, lists them',
  usage: `[<theme>|${OFF}]`,
  async run(args) {
    const [name] = args;
    if (args.length > 1 || (name && name !== OFF && !Object.hasOwn(THEMES, name))) {
      console.error(`${args.length > 1 ? 'One theme at a time' : `No theme "${name}"`}. Themes: ${Object.keys(THEMES).join(', ')}, or ${OFF}.`);
      return 1;
    }
    if (!name) {
      const now = existsSync(themeFile()) ? readFileSync(themeFile(), 'utf8') : '';
      for (const [title, { icon, names }] of Object.entries(THEMES)) {
        const on = now === pluginText(title) ? '   (on)' : '';
        console.log(`  ${icon}  ${title.padEnd(12)}${names.slice(0, 5).join(', ')}...${on}`);
      }
      console.log(`\nPick one: ${NAME} theme cheese. Back to plain names: ${NAME} theme ${OFF}.`);
      return 0;
    }
    if (whose() === 'theirs') {
      console.error(`${tilde(themeFile())} is a plugin of your own, so it stays as it is. Rename it to use a theme.`);
      return 1;
    }
    if (name === OFF) {
      console.log(removeTheme() ? 'New agents get plain names again.' : 'No theme was on.');
      return 0;
    }
    mkdirSync(dirname(themeFile()), { recursive: true });
    writeFileSync(themeFile(), pluginText(name));
    const { icon, names } = THEMES[name]!;
    console.log(`${icon} New agents will be called ${names[0]}, ${names[1]}, ${names[2]}... The ones you have keep their names.`);
    return 0;
  },
};
