import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from '../website/build.ts';
import { scratchDir } from './scratch.ts';

test('every link of the site leads somewhere: a page, a file or a heading it has', () => {
  const out = scratchDir('website');
  build(out);
  const page = (path: string) => join(out, path === '/' ? 'index.html' : existsSync(join(out, `${path}.html`)) ? `${path}.html` : path);
  const broken: string[] = [];
  for (const path of ['/', '/docs', '/docs/customize', '/docs/how-it-works', '/docs/claude-code-and-codex', '/docs/plugins', '/docs/design', '/404']) {
    const html = readFileSync(page(path), 'utf8');
    expect(html).not.toContain('{{');
    for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^https?:/.test(link!)) continue;
      const [target, anchor] = link!.split('#');
      const file = page(target || path);
      if (!existsSync(file) || (anchor && !readFileSync(file, 'utf8').includes(`id="${anchor}"`))) broken.push(`${path}: ${link}`);
    }
  }
  expect(broken).toEqual([]);
  rmSync(out, { recursive: true, force: true });
});

test('llms.txt is what the format asks for, leads only to pages the site has, and gives the commands the README gives', () => {
  const out = scratchDir('website-llms');
  build(out);
  const text = readFileSync(join(out, 'llms.txt'), 'utf8');
  expect(text).toMatch(/^# ohmywired\n\n> .+\n/);
  // Under a second-level heading, only a list of links, with at most a line about it.
  for (const section of text.split(/^## /m).slice(1)) {
    const lines = section.split('\n').slice(1).filter(Boolean);
    expect(lines.filter((line) => !/^- \[[^\]]+\]\(https:\/\/\S+\): \S/.test(line)).length).toBeLessThanOrEqual(1);
  }
  const markdown = ['docs.md', 'docs/customize.md', 'docs/how-it-works.md', 'docs/claude-code-and-codex.md', 'docs/plugins.md', 'docs/design.md'].map((file) => readFileSync(join(out, file), 'utf8'));
  for (const page of [text, ...markdown]) {
    expect(page).not.toContain('{{');
    for (const [, link] of page.matchAll(/\]\(([^)\s]+)\)/g)) {
      expect(link).toMatch(/^(https:\/\/|#)/);
      const [path] = link!.replace('https://ohmywired.com', '').split('#');
      if (path?.startsWith('/')) expect(existsSync(join(out, path))).toBe(true);
    }
  }
  const setup = text.slice(0, text.indexOf('### Use it')).matchAll(/```sh\n([\s\S]*?)```/g);
  const readme = readFileSync(join(import.meta.dir, '..', '..', 'README.md'), 'utf8');
  for (const [, block] of setup) for (const line of block!.split('\n')) if (line && !/^(#|export )/.test(line)) expect(readme).toContain(line);
  rmSync(out, { recursive: true, force: true });
});

test('every page counts its visits, with a host the server lets a page load from and send to', () => {
  const out = scratchDir('website-analytics');
  build(out);
  const policy = readFileSync(join(import.meta.dir, '..', '..', 'vercel.json'), 'utf8').match(/"Content-Security-Policy",\s*"value": "([^"]+)"/)![1]!;
  for (const file of ['index.html', 'docs.html', 'docs/customize.html', '404.html']) {
    const [, host] = readFileSync(join(out, file), 'utf8').match(/<script defer src="(https:\/\/[^/]+)\/script\.js" data-website-id="[0-9a-f-]{36}" data-domains="ohmywired\.com"/)!;
    for (const directive of ['script-src', 'connect-src']) expect(policy).toMatch(new RegExp(`${directive} 'self' ${host}(;|$)`));
  }
  rmSync(out, { recursive: true, force: true });
});
