// The page reads whole without this file. It adds what moves and what answers: the copy buttons, the tabs, the hero's
// exchange, the cable down the page, the terminal to type in, the restart and the themes.

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls `first` when the reader first gets to `element`. */
function onceSeen(element, first) {
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    seen.disconnect();
    first();
  }, { threshold: 0.3 });
  seen.observe(element);
}

// What moves by CSS moves only while it is on the screen.
document.documentElement.classList.add('js');
const onScreen = new IntersectionObserver((entries) => {
  for (const entry of entries) entry.target.classList.toggle('seen', entry.isIntersecting);
}, { threshold: 0.15 });
for (const element of document.querySelectorAll('.times, .folders, .exchange')) onScreen.observe(element);

for (const button of document.querySelectorAll('.copy')) {
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(button.parentElement.querySelector('pre').textContent);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy'), 1500);
  });
}

for (const tabs of document.querySelectorAll('.tabs')) {
  const panels = [...tabs.querySelectorAll('.tab')];
  const list = document.createElement('div');
  list.className = 'tablist';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Your agent');
  const buttons = panels.map((panel, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `tab-${index}`;
    button.textContent = panel.dataset.tab;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `panel-${index}`);
    panel.id = `panel-${index}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    button.addEventListener('click', () => show(index));
    return button;
  });
  function show(chosen) {
    buttons.forEach((button, index) => {
      button.setAttribute('aria-selected', String(index === chosen));
      button.tabIndex = index === chosen ? 0 : -1;
      panels[index].hidden = index !== chosen;
    });
  }
  list.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = (buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length;
    show(next);
    buttons[next].focus();
  });
  list.append(...buttons);
  tabs.prepend(list);
  show(0);
}

const stage = document.getElementById('demo');
if (stage) {
  const paths = stage.querySelectorAll('.cable path');
  const core = stage.querySelector('.cable-core');
  const pulse = stage.querySelector('.pulse');
  const replay = stage.querySelector('.replay');
  const [claude, codex] = stage.querySelectorAll('.pane');

  /** Hangs the cable between the two ports, wherever the layout put them. */
  function hang() {
    const frame = stage.getBoundingClientRect();
    const out = stage.querySelector('.port-out').getBoundingClientRect();
    const into = stage.querySelector('.port-in').getBoundingClientRect();
    const x1 = out.left + out.width / 2 - frame.left;
    const y1 = out.bottom - frame.top - 3;
    const x2 = into.left - frame.left + 3;
    const y2 = into.top + into.height / 2 - frame.top;
    // Down from one port, out to the left as a slack cable falls, and into the other.
    const slack = Math.min(120, x1 + 6);
    for (const path of paths) path.setAttribute('d', `M${x1} ${y1} C${x1} ${y1 + 90} ${x1 - slack} ${y2} ${x2} ${y2}`);
  }
  new ResizeObserver(hang).observe(stage);

  /** Sends the pulse along the cable: from Claude Code to Codex, or back. */
  function send(back) {
    const length = core.getTotalLength();
    const started = performance.now();
    pulse.style.opacity = 1;
    return new Promise((resolve) => {
      requestAnimationFrame(function move(now) {
        const at = Math.min(1, (now - started) / 650);
        const point = core.getPointAtLength(length * (back ? 1 - at : at));
        pulse.setAttribute('cx', point.x);
        pulse.setAttribute('cy', point.y);
        if (at < 1) return requestAnimationFrame(move);
        pulse.style.opacity = 0;
        resolve();
      });
    });
  }

  async function play() {
    replay.hidden = true;
    const lines = [...stage.querySelectorAll('[data-step]')].sort((a, b) => a.dataset.step - b.dataset.step);
    stage.classList.add('playing');
    for (const line of lines) line.classList.remove('on');
    const show = (step) => lines[step].classList.add('on');
    await wait(400);
    show(0);
    claude.classList.add('busy');
    await wait(1300);
    show(1);
    await wait(900);
    await send(false);
    claude.classList.remove('busy');
    codex.classList.add('busy');
    show(2);
    await wait(1300);
    show(3);
    await wait(1100);
    show(4);
    await wait(900);
    await send(true);
    claude.classList.add('busy');
    show(5);
    await wait(1300);
    show(6);
    claude.classList.remove('busy');
    replay.hidden = false;
  }

  replay.addEventListener('click', play);
  if (!still) onceSeen(stage, play);
}

// The cable down the page: out of each panel with `data-plug` and into the next, as far as the reader has scrolled.
const page = document.querySelector('.page');
const plugs = [...document.querySelectorAll('[data-plug]')];
if (page && plugs.length) {
  page.insertAdjacentHTML('afterbegin', '<svg class="trunk" aria-hidden="true"><path class="cable-shade" /><path class="cable-core" /><circle class="tip" r="7" /></svg>');
  const trunk = page.querySelector('.trunk');
  const lines = trunk.querySelectorAll('path');
  const tip = trunk.querySelector('.tip');
  let total = 0;
  /** The cable's height on the page at each of its STEPS + 1 even steps. */
  let heights = [];
  const STEPS = 240;

  function draw() {
    if (!total) return;
    const reach = still ? Infinity : innerHeight * 0.72 - page.getBoundingClientRect().top;
    let step = 0;
    while (step < STEPS && heights[step + 1] <= reach) step++;
    const between = step < STEPS ? Math.max(0, Math.min(1, (reach - heights[step]) / (heights[step + 1] - heights[step] || 1))) : 0;
    const length = ((step + between) / STEPS) * total;
    for (const line of lines) line.style.strokeDasharray = `${length} ${total + 20}`;
    const point = lines[0].getPointAtLength(length);
    tip.setAttribute('cx', point.x);
    tip.setAttribute('cy', point.y);
    tip.style.opacity = length > 0 && length < total ? 1 : 0;
  }

  /** Lays it again wherever the layout put the panels. Where the panels stack, it is not shown. */
  function lay() {
    total = 0;
    if (getComputedStyle(trunk).display === 'none') return;
    const frame = page.getBoundingClientRect();
    const ends = plugs.map((panel) => {
      const box = panel.getBoundingClientRect();
      const [into, out = into] = panel.dataset.plug.split(' ').map((part) => box.left - frame.left + box.width * Number(part));
      return { into, out, top: box.top - frame.top + 8, bottom: box.bottom - frame.top - 8 };
    });
    let path = `M${ends[0].out} ${ends[0].bottom}`;
    for (let index = 1; index < ends.length; index++) {
      const from = ends[index - 1];
      const to = ends[index];
      const drop = (to.top - from.bottom) * 0.5;
      // Between panels it hangs slack, but where it runs straight down between two texts. Behind a panel, straight across.
      const slack = Math.abs(from.out - to.into) < 8 ? 0 : 110;
      path += ` C${from.out - slack} ${from.bottom + drop} ${to.into + slack / 2} ${to.top - drop} ${to.into} ${to.top}`;
      if (index < ends.length - 1) path += ` C${to.into} ${(to.top + to.bottom) / 2} ${to.out} ${(to.top + to.bottom) / 2} ${to.out} ${to.bottom}`;
    }
    for (const line of lines) line.setAttribute('d', path);
    total = lines[0].getTotalLength();
    heights = Array.from({ length: STEPS + 1 }, (_, step) => lines[0].getPointAtLength((total * step) / STEPS).y);
    draw();
  }
  let asked = false;
  addEventListener('scroll', () => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      draw();
    });
  }, { passive: true });
  new ResizeObserver(lay).observe(page);
}

// The terminal to type in: messages come while there is text, and go in once it is sent or cleared.
const terminal = document.getElementById('try');
if (terminal) {
  const log = terminal.querySelector('.log');
  const input = terminal.querySelector('input');
  const ghost = terminal.querySelector('.ghost');
  const waits = terminal.querySelector('.waits');
  const say = document.querySelector('.say');
  const MAIL = [
    ['nightly-tests', 'kind="automation" ', 'main is red. Find out why.'],
    ['AgentDerek', '', 'The /v1/invoices route is gone. You can drop its test.'],
    ['AgentWhelk', '', 'Web is on v2 now.'],
  ];
  let next = 0;
  let queue = [];
  let coming = 0;

  /** What the log grows to once something new is in it: room for a prompt and the three messages after it. */
  const OPEN = '243px';

  function write(kind, text, head) {
    if (log.style.height !== OPEN) {
      // From its height in pixels, or there is nothing to move from.
      log.style.height = `${log.offsetHeight}px`;
      void log.offsetHeight;
      log.style.height = OPEN;
    }
    const line = document.createElement('p');
    line.className = `${kind} new`;
    if (head) line.append(Object.assign(document.createElement('b'), { textContent: head }));
    line.append(text);
    log.append(line);
    while (log.children.length > 9) log.firstChild.remove();
  }
  function status() {
    const names = [...new Set(queue.map(([from]) => from))];
    const from = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    waits.textContent = queue.length ? `⚠ omw: ${queue.length === 1 ? '1 message' : `${queue.length} messages`} from ${from} waiting: send or clear your input to let ${queue.length === 1 ? 'it' : 'them'} in` : '';
    waits.classList.remove('bump');
    void waits.offsetWidth;
    if (queue.length) waits.classList.add('bump');
  }
  function arrive() {
    queue.push(MAIL[next++ % MAIL.length]);
    status();
    say.textContent = queue.length === 1 ? 'A message came in. It waits for you.' : `${queue.length} messages now. Still your turn.`;
    coming = queue.length < MAIL.length ? setTimeout(arrive, 3200) : -1;
  }
  async function letIn(words) {
    clearTimeout(coming);
    coming = 0;
    const mail = queue;
    queue = [];
    status();
    say.textContent = mail.length ? words : 'Sent. Nothing was waiting this time. Type a little longer.';
    for (const [from, kind, text] of mail) {
      await wait(450);
      write('mail', text, `<omw_7v4a9 ${kind}from="${from}">`);
    }
  }
  /** Follows what is in the box, whoever types it. */
  function typed(text) {
    if (text && !coming) coming = setTimeout(arrive, 1100);
    if (!text && (queue.length || coming)) {
      if (queue.length) letIn('You cleared it, so they went in.');
      else {
        clearTimeout(coming);
        coming = 0;
      }
    }
  }
  const label = ghost.firstChild;
  const EXAMPLE = label.data;
  let shown = false;
  /** The example that plays by itself stops for good once the reader takes over. */
  function takeOver() {
    if (shown) return;
    shown = true;
    ghost.hidden = true;
    clearTimeout(coming);
    coming = 0;
    queue = [];
    status();
    say.textContent = 'Go on, type something.';
  }
  input.addEventListener('focus', takeOver);
  input.addEventListener('input', () => typed(input.value));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || !input.value.trim()) return;
    write('mine', `❯ ${input.value}`);
    input.value = '';
    letIn('You finished first. Then they went in.');
  });

  async function example() {
    for (const letter of EXAMPLE) {
      if (shown) return;
      label.data += letter;
      typed(label.data);
      await wait(70);
    }
    await wait(5200);
    if (!shown) say.textContent = `${queue.length} messages, and nobody touched your text. Your turn: type something.`;
  }
  if (!still) {
    label.data = '';
    waits.textContent = '';
    say.textContent = 'Go on, type something.';
    next = 0;
    onceSeen(terminal, example);
  }
}

const machine = document.getElementById('machine');
if (machine) {
  const panes = [...machine.querySelectorAll('.rack span')];
  const line = machine.querySelector('code');
  const button = machine.querySelector('button');
  /** The panes a message waits for: it wakes these, and the other stays idle. */
  const woken = panes.filter((pane) => pane.classList.contains('busy'));
  async function restart() {
    button.disabled = true;
    for (const pane of panes) {
      pane.classList.remove('busy');
      pane.classList.add('off');
    }
    line.textContent = 'restarting...';
    await wait(1500);
    line.textContent = '$ herdr';
    await wait(700);
    for (const pane of panes) {
      pane.querySelector('em').textContent = 'idle';
      pane.classList.remove('off');
      await wait(350);
    }
    line.textContent = 'all 3 are back';
    await wait(900);
    for (const pane of woken) {
      pane.classList.add('mailed');
      line.textContent = 'a message was waiting';
      await wait(1300);
      pane.classList.replace('mailed', 'busy');
      pane.querySelector('em').textContent = 'working';
      line.textContent = 'it woke up and got to work';
      await wait(1100);
    }
    line.textContent = '2 messages woke 2 agents';
    button.disabled = false;
  }
  button.hidden = false;
  button.addEventListener('click', restart);
  if (!still) onceSeen(machine, restart);
}

const chips = [...document.querySelectorAll('.chips button')];
if (chips.length) {
  const title = document.getElementById('theme');
  const command = document.getElementById('theme-command');
  const line = document.getElementById('theme-line');
  let chosen = false;
  function wear(chip) {
    for (const other of chips) other.setAttribute('aria-pressed', String(other === chip));
    const { theme, icon, names } = chip.dataset;
    const [name, sender] = names.split(' ');
    title.textContent = theme;
    command.textContent = theme;
    line.textContent = `${icon} ${name} · shop · ✉ from ${sender}`;
  }
  for (const chip of chips) {
    chip.addEventListener('click', () => {
      chosen = true;
      wear(chip);
    });
  }
  // Tries each one once, and ends where it started, unless the reader picks.
  if (!still) {
    onceSeen(chips[0].parentElement, async () => {
      const start = chips.findIndex((chip) => chip.getAttribute('aria-pressed') === 'true');
      for (let step = 1; step <= chips.length; step++) {
        await wait(1500);
        if (chosen) return;
        wear(chips[(start + step) % chips.length]);
      }
    });
  }
}
