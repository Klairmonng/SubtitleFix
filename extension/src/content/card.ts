import { episodeCode } from '../core/title.ts';
import { languageName } from '../shared/languages.ts';
import { createHost, keepMounted } from './mount.ts';
import type { TitleGuess } from '../sites/types.ts';

/** What the card shows below its header. */
export type View =
  | { kind: 'ask'; guess: TitleGuess }
  | { kind: 'form'; guess?: TitleGuess }
  | {
      kind: 'status';
      tone: 'busy' | 'ok' | 'warn' | 'error';
      text: string;
      detail?: string;
      /** Show an "Open settings" button. */
      settings?: boolean;
      /** Extra action button (e.g. show an unsynced fallback). */
      action?: { label: string; run: () => void };
      /** Show the title form again, filled in with this. */
      retry?: TitleGuess;
    };

interface CardActions {
  /** `language`: search only this one instead of the user's languages. */
  search(guess: TitleGuess, language?: string): void;
  loadFile(file: File): void;
  turnOff(): void;
  openSettings(): void;
  /** The × was pressed. */
  closed(): void;
}

export const titleText = (g: TitleGuess) =>
  g.season && g.number ? `${g.title} ${episodeCode(g.season, g.number)}` : g.year ? `${g.title} (${g.year})` : g.title;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

const CSS = `
  .card { width: 300px; box-sizing: border-box; padding: 10px 12px 10px 14px; border-radius: 10px;
          background: #1c1c1e; color: #eee; font: 13px/1.45 system-ui, Arial, sans-serif;
          box-shadow: 0 6px 24px #000a; }
  .head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
  .brand { font-weight: 600; color: #fff; }
  .x { background: none; border: 0; color: #aaa; font: 22px/1 Arial, sans-serif; cursor: pointer; padding: 0 2px; }
  .x:hover { color: #fff; }
  .q { font-size: 15px; color: #fff; margin: 0 0 10px; }
  .row, form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  form { margin-top: 10px; }
  button { font: inherit; cursor: pointer; }
  .primary, .secondary { border: 0; border-radius: 6px; padding: 5px 14px; color: #fff; }
  .primary { background: #2d6cdf; } .primary:hover { background: #3b7af0; }
  .secondary { background: #3a3a3c; } .secondary:hover { background: #48484a; }
  .action { margin-top: 10px; }
  input { box-sizing: border-box; background: #2c2c2e; border: 1px solid #48484a; border-radius: 6px;
          color: #fff; font: inherit; padding: 4px 8px; }
  input[name=title] { width: 100%; } input[name=year], input[name=season] { width: 72px; } input[name=episode] { width: 64px; }
  .status { display: flex; gap: 8px; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; }
  .busy { background: #8e8e93; animation: pulse .8s infinite alternate; }
  .ok { background: #30d158; } .warn { background: #ffd60a; } .error { background: #ff453a; }
  @keyframes pulse { to { opacity: .25; } }
  .text { color: #fff; }
  .detail { color: #aaa; font-size: 12px; white-space: pre-line; overflow-wrap: anywhere; }
  .foot { display: flex; gap: 14px; margin-top: 10px; padding-top: 7px; border-top: 1px solid #333; font-size: 12px; }
  .link { background: none; border: 0; padding: 0; color: #9ab; cursor: pointer; text-decoration: underline; }
  .link:hover { color: #cde; }
  .link input { display: none; }
`;

/** The SubFix card: top right, above the player (also in fullscreen). The toolbar icon toggles it. */
export class Card {
  view?: View;
  /** Our subtitles are on the video: offer other languages and to turn them off. */
  on = false;
  /** With subtitles on: "Show in <language>" for each of these, searching this title. */
  switchTo?: { guess: TitleGuess; languages: string[] };
  private readonly host: HTMLElement;
  private readonly main: HTMLElement;
  private timer = 0;

  constructor(private readonly actions: CardActions) {
    const { host, root } = createHost();
    this.host = host;
    Object.assign(host.style, { top: '12px', right: '12px' });
    const file = h('input', { type: 'file', accept: '.srt,.vtt,.ttml,.dfxp,.xml' });
    file.addEventListener('change', () => {
      if (file.files?.[0]) actions.loadFile(file.files[0]);
      file.value = '';
    });
    this.main = h('div');
    root.append(
      h('style', { textContent: CSS }),
      h(
        'div',
        { className: 'card' },
        h('div', { className: 'head' },
          h('span', { className: 'brand' }, 'SubFix'),
          h('button', { className: 'x', title: 'Close', ariaLabel: 'Close', onclick: () => (this.close(), actions.closed()) }, '×'),
        ),
        this.main,
        h('div', { className: 'foot' },
          h('label', { className: 'link', title: 'Pick a subtitle file on your computer; it is synced the same way' }, 'Load file…', file),
          h('button', { className: 'link', onclick: () => actions.openSettings() }, 'Settings'),
        ),
      ),
    );
  }

  get isOpen(): boolean {
    return this.timer !== 0;
  }

  /** Returns whether the card is now open. */
  toggle(): boolean {
    if (this.isOpen) this.close();
    else {
      keepMounted(this.host);
      this.timer = window.setInterval(() => keepMounted(this.host), 500);
    }
    return this.isOpen;
  }

  private close() {
    clearInterval(this.timer);
    this.timer = 0;
    this.host.remove();
  }

  show(view: View) {
    this.view = view;
    const parts: Node[] = [];
    if (view.kind === 'ask') {
      parts.push(
        h('p', { className: 'q' }, 'Is this ', h('b', {}, titleText(view.guess)), '?'),
        h('div', { className: 'row' },
          h('button', { className: 'primary', onclick: () => this.actions.search(view.guess) }, 'Yes'),
          h('button', { className: 'secondary', onclick: () => this.show({ kind: 'form', guess: view.guess }) }, 'No'),
        ),
      );
    } else if (view.kind === 'form') {
      parts.push(h('p', { className: 'q' }, view.guess?.episode ? 'Which episode is this?' : 'Which film is this?'), this.form(view.guess, true));
    } else {
      parts.push(
        h('div', { className: 'status' },
          h('span', { className: `dot ${view.tone}` }),
          h('div', {}, h('div', { className: 'text' }, view.text), ...(view.detail ? [h('div', { className: 'detail' }, view.detail)] : [])),
        ),
      );
      if (view.settings) parts.push(h('div', { className: 'action' }, h('button', { className: 'secondary', onclick: () => this.actions.openSettings() }, 'Open settings')));
      if (view.action) parts.push(h('div', { className: 'action' }, h('button', { className: 'secondary', onclick: view.action.run }, view.action.label)));
      if (view.retry) parts.push(this.form(view.retry));
    }
    if (this.on) {
      const sw = this.switchTo;
      parts.push(
        h('div', { className: 'row action' },
          ...(sw?.languages ?? []).map((code) => h('button', { className: 'secondary', onclick: () => this.actions.search(sw!.guess, code) }, `Show in ${languageName(code)}`)),
          h('button', { className: 'link', title: 'Choose your languages in Settings', onclick: () => this.actions.openSettings() }, 'Other language…'),
        ),
        h('div', { className: 'action' }, h('button', { className: 'secondary', onclick: () => this.actions.turnOff() }, 'Turn off subtitles')),
      );
    }
    this.main.replaceChildren(...parts);
  }

  /** Title and year for a film; with a season and episode, that episode of the series named. */
  private form(guess?: TitleGuess, focus = false): HTMLFormElement {
    const title = h('input', { name: 'title', placeholder: 'Title', value: guess?.title ?? '' });
    const year = h('input', { name: 'year', type: 'number', placeholder: 'Year', min: '1900', max: '2100', value: guess?.year ? String(guess.year) : '' });
    const season = h('input', { name: 'season', type: 'number', placeholder: 'Season', min: '1', value: guess?.season ? String(guess.season) : '' });
    const episode = h('input', { name: 'episode', type: 'number', placeholder: 'Ep.', min: '1', value: guess?.number ? String(guess.number) : '' });
    const form = h('form', {}, title, year, season, episode, h('button', { className: 'primary', type: 'submit' }, 'Search'));
    /** The first field still needed, if any. */
    const missing = () =>
      !title.value.trim() ? title
      : !season.value && !episode.value && !guess?.episode ? undefined
      : !(Number(season.value) >= 1) && !(Number(episode.value) >= 1) ? season
      : !(Number(episode.value) >= 1) ? episode
      : season.value && !(Number(season.value) >= 1) ? season
      : undefined;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const field = missing();
      if (field) return field.focus();
      const name = title.value.trim();
      const y = Number(year.value);
      if (season.value || episode.value) this.actions.search({ title: name, episode: true, season: Number(season.value) || 1, number: Number(episode.value) });
      else this.actions.search({ title: name, year: y >= 1900 && y <= 2100 ? y : undefined });
    });
    if (focus) requestAnimationFrame(() => (missing() ?? title).select());
    return form;
  }
}
