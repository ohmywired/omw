// The page reads whole without this file: it adds the copy buttons, the tabs, and the hero's exchange, played once.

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

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      play();
    }, { threshold: 0.3 });
    seen.observe(stage);
  }
}
