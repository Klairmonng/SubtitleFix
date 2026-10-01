/** How our subtitles look and where they sit (Settings). */
export interface Look {
  /** Text size, % of the default (4.5% of the video height). */
  textSize: number;
  /** Bottom of the lines, % of the video height above its bottom edge. */
  position: number;
  textColor: string;
  /** Background box opacity, 0–100 %. */
  backgroundOpacity: number;
  /** Move up above the player's control bar while it shows. */
  liftAboveControls: boolean;
}

export const DEFAULT_LOOK: Look = { textSize: 100, position: 8, textColor: '#ffffff', backgroundOpacity: 60, liftAboveControls: true };

export const MAX_POSITION = 60;
/** Space between the control bar and the lines, % of the video height. */
const ABOVE_CONTROLS = 1;

/** `controls`: top of the player's control bar while it shows, % of the video height from its bottom. */
export function layout(look: Look, videoHeight: number, controls?: number): { fontPx: number; bottomPct: number } {
  const lift = controls !== undefined && look.liftAboveControls ? controls + ABOVE_CONTROLS : 0;
  return {
    fontPx: Math.max(12, videoHeight * 0.045 * (look.textSize / 100)),
    bottomPct: Math.max(look.position, lift),
  };
}

export type Hotkey = { nudge: number } | { move: number };

/** Our keys: [ / ] subtitles 0.1 s earlier / later (with Shift: 1 s); Alt+↑ / Alt+↓ move them up / down. */
export function hotkey(e: Pick<KeyboardEvent, 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>): Hotkey | undefined {
  if (e.ctrlKey || e.metaKey) return undefined;
  const step = e.shiftKey ? 1 : 0.1;
  if (!e.altKey && e.code === 'BracketLeft') return { nudge: -step };
  if (!e.altKey && e.code === 'BracketRight') return { nudge: step };
  if (e.altKey && !e.shiftKey && e.code === 'ArrowUp') return { move: 1 };
  if (e.altKey && !e.shiftKey && e.code === 'ArrowDown') return { move: -1 };
  return undefined;
}
