import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { THEMES } from '../lib/themes.ts';

/**
 * Builds ohmywired.com into `<out>`: the landing page, and the docs from the repository's own Markdown, so the site and
 * the repository never say different things. `bun src/website/build.ts <out>`.
 */

const HERE = import.meta.dirname;
const ROOT = join(HERE, '..', '..');
const SITE = 'https://ohmywired.com';
const REPOSITORY = 'https://github.com/ohmywired/omw';

interface Page {
  /** Its Markdown, from the repository's root. */
  source: string;
  /** Its address on the site. */
  path: string;
  /** Its name in the docs' menu. */
  name: string;
  title: string;
  description: string;
}

const PAGES: Page[] = [
  {
    source: 'README.md',
    path: '/docs',
    name: 'Get started',
    title: 'Install ohmywired for Claude Code, Codex, OpenCode, omp and Pi',
    description: 'Set up ohmywired so that Claude Code, Codex, OpenCode, omp and Pi can message each other in your terminal. Each step, every command, and how to undo it.',
  },
  {
    source: 'docs/customize.md',
    path: '/docs/customize',
    name: 'Make it yours',
    title: 'Name your coding agents and give them roles: ohmywired',
    description: 'Call your agents Brie, Neo or any name you like. Make one a reviewer, keep projects apart in groups, and give them shared instructions.',
  },
  {
    source: 'docs/how-it-works.md',
    path: '/docs/how-it-works',
    name: 'How it works',
    title: 'How ohmywired delivers messages between coding agents',
    description: 'When a message wakes Claude Code, Codex, OpenCode, omp or Pi, when it waits for you to finish typing, how its sender is known, and what is not guaranteed.',
  },
  {
    source: 'docs/claude-code-and-codex.md',
    path: '/docs/claude-code-and-codex',
    name: 'Claude Code and Codex',
    title: 'How to make Claude Code and Codex talk to each other',
    description: 'Let Claude Code message Codex, and Codex message Claude Code, without copying text between terminals. How to set it up, and how it compares to other ways.',
  },
  {
    source: 'docs/plugins.md',
    path: '/docs/plugins',
    name: 'Plugins',
    title: 'ohmywired plugins: rules and code for your coding agents',
    description: 'One TypeScript file decides who may message whom, keeps a workspace private, or compacts an agent with a handoff. With examples you can copy.',
  },
  {
    source: 'docs/design.md',
    path: '/docs/design',
    name: 'Design choices',
    title: "Why ohmywired doesn't type into your agents' panes",
    description: "Typing into another agent's tmux or herdr pane ruins your prompt, and looks like you wrote it. What ohmywired does instead, and why it uses herdr.",
  },
];

/**
 * Counts visits in Umami, which sets no cookie: only on the site itself, and not for a browser that asks not to be
 * tracked. An element with `data-umami-event` counts its clicks. vercel.json's policy names this host.
 */
const ANALYTICS =
  '<script defer src="https://analytics.sambatista.com/script.js" data-website-id="32979c87-169e-4cc8-9a7a-ed7bf013c657" data-domains="ohmywired.com" data-do-not-track="true" data-exclude-hash="true"></script>';

const LOGO =
  '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 5h24v17h-5v5H9v-5H4z" fill="none" stroke="#ffcb2e" stroke-width="3" stroke-linejoin="round"/><path d="M10 6v6M14 6v6M18 6v6M22 6v6" stroke="#ffcb2e" stroke-width="2"/></svg>';

const header = (here: string) => `<header class="top"><div>
      <a class="brand" href="/">${LOGO}ohmywired</a>
      <nav aria-label="Main"><a href="/docs"${here.startsWith('/docs') ? ' aria-current="true"' : ''}>Docs</a><a href="${REPOSITORY}" data-umami-event="github" data-umami-event-where="top">GitHub</a></nav>
    </div></header>`;

const footer = `<footer class="bottom"><div>
      <p>Made by <a href="https://sambatista.com">Samuel Batista</a>. Free and open source, MIT licensed. No cookies here.</p>
      <nav aria-label="Footer">${PAGES.map((page) => `<a href="${page.path}">${page.name}</a>`).join('')}<a href="${REPOSITORY}" data-umami-event="github" data-umami-event-where="bottom">GitHub</a></nav>
    </div></footer>`;

/** An envelope that opens: its flap is drawn twice, closed in front of the letter and open behind it. */
const letter =
  '<svg class="letter" viewBox="0 0 36 26"><rect class="back" width="36" height="26" rx="3"/><path class="flap up" d="M1 1h34L18 15z"/><g class="paper"><rect x="4" y="3" width="28" height="20" rx="1.5"/><path d="M9 8h18M9 12h12"/></g><path class="front" d="M0 3l18 13L36 3v20a3 3 0 0 1-3 3H3a3 3 0 0 1-3-3z"/><path class="flap down" d="M1 1h34L18 15z"/></svg>';

/** The themes of `omw theme`, each a button that carries what a status line needs to show it. */
const themes = Object.entries(THEMES)
  .map(([name, { icon, names }]) => `<button type="button" data-theme="${name}" data-icon="${icon}" data-names="${names.slice(0, 2).join(' ')}" aria-pressed="${name === 'cheese'}">${icon} ${name}</button>`)
  .join('');

/** A page's Markdown. The README opens with a banner for GitHub, up to its mark; the site has its own title. */
const markdownOf = (page: Page) => readFileSync(join(ROOT, page.source), 'utf8').replace(/^[\s\S]*<!-- docs -->/, '# Get started');

/** A page's Markdown for agents, each link a whole address: another page's Markdown, else the file in the repository. */
function markdownPage(page: Page): string {
  return markdownOf(page).replace(/(\]\()([^)\s]+)\)/g, (_, start: string, href: string) => {
    const image = /^(?:docs\/)?images\/(.+)/.exec(href);
    if (image) return `${start}${SITE}/images/${image[1]})`;
    if (href.startsWith('#')) return `${start}${href})`;
    const [address = '', anchor] = linkOnSite(href, page.source).split('#');
    return `${start}${address.startsWith('/') ? `${SITE}${address}.md` : address}${anchor ? `#${anchor}` : ''})`;
  });
}

/** A link in the Markdown as the site serves it: another page of the docs, else the file in the repository. */
function linkOnSite(href: string, source: string): string {
  if (/^(https?:|#|mailto:)/.test(href)) return href;
  const [file = '', anchor] = href.split('#');
  const target = join(dirname(source), file);
  const page = PAGES.find((candidate) => candidate.source === target);
  return `${page ? page.path : `${REPOSITORY}/blob/main/${target}`}${anchor ? `#${anchor}` : ''}`;
}

function docsPage(page: Page): string {
  const body = Bun.markdown
    .html(markdownOf(page), { headings: true })
    .replace(/src="(?:docs\/)?images\//g, 'src="/images/')
    .replace(/(<a href=")([^"]+)"/g, (_, start: string, href: string) => `${start}${linkOnSite(href, page.source)}"`)
    .replaceAll('<table>', '<div class="table"><table>')
    .replaceAll('</table>', '</table></div>');
  const sections = [...body.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)].map(([, id, heading = '']) => `<a href="#${id}">${heading.replace(/<[^>]+>/g, '')}</a>`).join('');
  const menu = PAGES.map((other) => (other === page ? `<a href="${other.path}" aria-current="page">${other.name}</a><div class="sections">${sections}</div>` : `<a href="${other.path}">${other.name}</a>`)).join('');
  const at = PAGES.indexOf(page);
  const turn = (to: Page | undefined, rel: 'prev' | 'next', label: string) => (to ? `<a href="${to.path}" rel="${rel}"><span>${label}</span>${to.name}</a>` : '');
  const turns = `<nav class="turns" aria-label="Previous and next page">${turn(PAGES[at - 1], 'prev', 'Previous')}${turn(PAGES[at + 1], 'next', 'Next')}</nav>`;
  return shell(page.path, page.title, page.description, `<main id="main" class="docs"><aside aria-label="Docs">${menu}</aside><article>${body}${turns}</article></main>`, { script: '/docs.js' });
}

function shell(path: string, title: string, description: string, main: string, { index = true, script = '' } = {}): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    ${index ? `<link rel="canonical" href="${SITE}${path}" />\n    <link rel="alternate" type="text/markdown" href="${path}.md" />\n    <link rel="describedby" type="text/markdown" href="/llms.txt" />` : '<meta name="robots" content="noindex" />'}
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="ohmywired" />
    ${index ? `<meta property="og:url" content="${SITE}${path}" />` : ''}
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${SITE}/og.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="ohmywired: help your coding agents talk to each other. Two ports joined by a yellow cable." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="theme-color" content="#0c0c0a" />
    <link rel="icon" href="/favicon.ico" sizes="32x32" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="stylesheet" href="/style.css" />
    ${script ? `<script src="${script}" type="module" blocking="render"></script>` : ''}
    ${ANALYTICS}
  </head>
  <body>
    <a class="skip" href="#main">Skip to content</a>
    ${header(path)}
    ${main}
    ${footer}
  </body>
</html>
`;
}

export function build(out: string): void {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'docs'), { recursive: true });
  const put = (path: string, text: string) => writeFileSync(join(out, path), text);
  cpSync(join(HERE, 'public'), out, { recursive: true });
  cpSync(join(ROOT, 'docs', 'images'), join(out, 'images'), { recursive: true });
  for (const file of ['style.css', 'site.js', 'docs.js']) cpSync(join(HERE, file), join(out, file));
  // On a dark tile, to be seen in a light browser too. public/favicon.ico (16, 32 and 48 px) is this, for what reads only that.
  const tile = '<rect width="32" height="32" rx="7" fill="#0c0c0a"/><g transform="translate(3.2 3.2) scale(.8)">';
  put('favicon.svg', LOGO.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace('><path', `>${tile}<path`).replace('</svg>', '</g></svg>'));
  put('index.html', readFileSync(join(HERE, 'index.html'), 'utf8').replace('{{header}}', header('/')).replace('{{footer}}', footer).replace('{{analytics}}', ANALYTICS).replace('{{themes}}', themes).replaceAll('{{letter}}', letter));
  for (const page of PAGES) {
    put(`${page.path}.html`, docsPage(page));
    // The Markdown itself, for agents: they read it better than HTML.
    put(`${page.path}.md`, markdownPage(page));
  }
  put(
    '404.html',
    shell('/404', 'Nothing here: ohmywired', 'This page does not exist.', '<main id="main" class="missing"><h1>Nothing is plugged in here.</h1><p class="lead">This page does not exist. <a href="/">Go to the start</a> or <a href="/docs">read the docs</a>.</p></main>', { index: false }),
  );
  put('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`);
  put(
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', ...PAGES.map((page) => page.path)].map((path) => `  <url><loc>${SITE}${path}</loc></url>`).join('\n')}\n</urlset>\n`,
  );
  mkdirSync(join(out, 'skills'));
  for (const skill of ['omw', 'omw-plugins']) cpSync(join(ROOT, 'docs', 'skills', skill, 'SKILL.md'), join(out, 'skills', `${skill}.md`));
  const pages = PAGES.map((page) => `- [${page.name}](${SITE}${page.path}.md): ${page.description}`).join('\n');
  put('llms.txt', readFileSync(join(HERE, 'llms.txt'), 'utf8').replace('{{pages}}', pages));
}

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) {
    console.error('Usage: bun src/website/build.ts <folder to write>');
    process.exit(1);
  }
  build(out);
  console.log(`Built ${out}`);
}
