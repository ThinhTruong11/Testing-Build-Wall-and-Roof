// The command line. Start typing anywhere in the app: the text goes to the small box at the bottom of the
// drawing area and shows beside the mouse as well. The commands themselves are listed in main.ts.

export interface Command {
  name: string;
  /** shorter ways to type it */
  short: string[];
  /** what it does, for the list */
  about: string;
  /** Does it, given the words typed after the name. Returns what to tell the user. */
  run: (words: string[]) => string;
}

/** Thrown by a command that cannot be done as typed; the text stays in the box to be put right. */
export class CommandError extends Error {}

const PROMPT = 'Type a command';

// A Vietnamese keyboard (Telex) turns "roof" into "r\u1ed3". These are the keys behind each mark.
const TELEX: Record<string, string> = { '\u0301': 's', '\u0300': 'f', '\u0309': 'r', '\u0303': 'x', '\u0323': 'j', '\u0306': 'w', '\u031b': 'w' };

/** The keys that were pressed, in order of the alphabet, as Telex marks can be typed late. */
function keys(word: string): string {
  let out = '';
  for (const c of word.replace(/\u0111/g, 'dd').normalize('NFD')) out += c === '\u0302' ? out.slice(-1) : TELEX[c] ?? c;
  return [...out.replace(/uw/g, 'w')].sort().join('');
}

/** The commands a typed word may mean, best first. */
export function matches(commands: Command[], typed: string): Command[] {
  const word = typed.toLowerCase();
  const names = (c: Command) => [c.name.toLowerCase(), ...c.short];
  const exact = commands.filter((c) => names(c).includes(word));
  const starts = commands.filter((c) => !exact.includes(c) && names(c).some((n) => n.startsWith(word)));
  const found = [...exact, ...starts];
  if (found.length || /^[ -~]*$/.test(word)) return found;
  return commands.filter((c) => names(c).some((n) => keys(n) === keys(word)));
}

export function commandLine(host: HTMLElement, commands: Command[]) {
  const box = document.createElement('input');
  box.className = 'command';
  box.placeholder = PROMPT;
  box.spellcheck = false;
  box.autocomplete = 'off';
  box.setAttribute('aria-label', 'Command');
  host.append(box);
  // beside the mouse, or above the box when that was clicked
  const near = document.createElement('div');
  near.className = 'command-near';
  near.hidden = true;
  const echo = document.createElement('div');
  echo.className = 'echo';
  const list = document.createElement('div');
  near.append(echo, list);
  document.body.append(near);

  let mouse = { x: 0, y: 0, over: false };
  let atMouse = false;
  let found: Command[] = [];
  let at = 0;
  let problem = '';

  const words = () => box.value.trim().split(/\s+/).filter(Boolean);

  function place() {
    const { offsetWidth: w, offsetHeight: h } = near;
    const r = box.getBoundingClientRect();
    let [x, y] = atMouse ? [mouse.x + 16, mouse.y + 16] : [r.left, r.top - h - 4];
    if (atMouse && y + h > innerHeight - 4) y = mouse.y - h - 8;
    near.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
    near.style.top = `${Math.max(4, y)}px`;
  }

  function render() {
    const [first = '', ...rest] = words();
    found = matches(commands, first);
    // once the name is finished only that command is meant
    if (rest.length || /\s$/.test(box.value)) found = found.slice(0, 1);
    at = Math.min(at, Math.max(0, found.length - 1));
    echo.hidden = !atMouse;
    echo.textContent = box.value || ' ';
    const lines = problem ? [] : found.map((c, i) => {
      const line = document.createElement('div');
      line.className = i === at ? 'line on' : 'line';
      const name = document.createElement('b');
      name.textContent = c.name;
      const about = document.createElement('span');
      about.textContent = c.about;
      line.append(name, about);
      // before the box loses the keyboard
      line.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        box.value = c.name;
        at = 0;
        enter();
      });
      return line;
    });
    if (!lines.length) {
      const line = document.createElement('div');
      line.className = 'line problem';
      line.textContent = problem || 'No such command';
      lines.push(line);
    }
    list.replaceChildren(...lines);
    near.classList.toggle('at-mouse', atMouse);
    near.hidden = document.activeElement !== box;
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    place();
  }

  function enter() {
    const [first, ...rest] = words();
    if (!first) return box.blur();
    const command = matches(commands, first)[rest.length ? 0 : at];
    if (!command) return;
    try {
      box.placeholder = command.run(rest);
      box.blur();
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      problem = e.message;
      render();
    }
  }

  box.addEventListener('focus', () => {
    at = 0;
    problem = '';
    render();
  });
  box.addEventListener('blur', () => {
    box.value = '';
    atMouse = false;
    near.hidden = true;
  });
  box.addEventListener('input', () => {
    at = 0;
    problem = '';
    render();
  });
  box.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === 'Enter') enter();
    else if (e.key === 'Escape') {
      box.placeholder = PROMPT;
      box.blur();
    } else if (step && found.length) {
      at = (at + step + found.length) % found.length;
      render();
    } else if (e.key === 'Tab' && box.value && found[at]) {
      box.value = `${found[at].name} `;
      at = 0;
      render();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });

  addEventListener('pointermove', (e) => {
    mouse = { x: e.clientX, y: e.clientY, over: host.contains(e.target as Node) };
    if (atMouse && mouse.over) place();
  });
  // typing anywhere but in another box starts a command; the key itself then lands in the box
  addEventListener('keydown', (e) => {
    const other = (e.target as HTMLElement).closest?.('input:not([type=checkbox]), select, textarea');
    if (other || e.ctrlKey || e.altKey || e.metaKey || !/^([\p{L}\p{N}]|Process)$/u.test(e.key)) return;
    atMouse = mouse.over;
    box.focus();
  });
}
