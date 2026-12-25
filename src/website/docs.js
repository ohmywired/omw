// The docs' menu marks the page without this file. With it, the mark slides along to the section being read.

const menu = document.querySelector('.docs aside');
const links = [...menu.querySelectorAll('.sections a')];
const headings = links.map((link) => document.getElementById(link.hash.slice(1)));
const still = matchMedia('(prefers-reduced-motion: reduce)');
/** Where a heading stops when its link is followed (`scroll-padding-top`), and a little below. */
const TOP = 88 + 32;

const marker = document.createElement('i');
marker.className = 'marker';
let marked;

/** The last heading above a line near the top of the window, or -1 before the first. */
function reading() {
  const left = document.documentElement.scrollHeight - innerHeight - scrollY;
  // The last sections cannot scroll up to the line, so over the last half window it comes down to them.
  const near = 1 - Math.min(1, Math.max(0, left) / (innerHeight / 2));
  if (near > 0) {
    const followed = links.findIndex((link) => link.hash === location.hash);
    const top = headings[followed]?.getBoundingClientRect().top;
    if (top >= 0 && top < innerHeight) return followed;
  }
  const line = TOP + near * (innerHeight - TOP);
  return headings.findLastIndex((heading) => heading.getBoundingClientRect().top <= line);
}

function place() {
  marker.style.transform = `translateY(${marked.offsetTop}px)`;
  marker.style.height = `${marked.offsetHeight}px`;
}

function mark() {
  const link = links[reading()] ?? menu.querySelector('[aria-current="page"]');
  if (link === marked) return;
  if (links.includes(marked)) marked.removeAttribute('aria-current');
  if (links.includes(link)) link.setAttribute('aria-current', 'location');
  marked = link;
  place();
  // In a window too low for the whole menu, it scrolls along.
  menu.scrollTo({ top: link.offsetTop - menu.clientHeight / 2, behavior: still.matches ? 'auto' : 'smooth' });
}

mark();
menu.append(marker);
menu.classList.add('tracked');
new ResizeObserver(place).observe(menu);

// At the end of a page, a followed link has nowhere to scroll.
addEventListener('hashchange', mark);
let asked = false;
addEventListener('scroll', () => {
  if (asked) return;
  asked = true;
  requestAnimationFrame(() => {
    asked = false;
    mark();
  });
}, { passive: true });
