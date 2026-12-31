// The palette of the bridge (SETTINGS · DISPLAY). Plots read Palette while they draw. The style sheets
// read the same sixteen colours as CSS variables, set here. The choice is kept in the browser.
import { Palette, type PaletteId } from '../game/Palette';

const KEY = 'doppler-shift.palette';

function paint(): void {
  const root = document.documentElement.style;
  for (const [name, color] of Object.entries(Palette.Inks)) root.setProperty(`--${name}`, color);
}

/** Paint the bridge once, before the first frame. */
export function loadPalette(): void {
  try {
    const saved = localStorage.getItem(KEY);
    const known = Palette.Ids.find((id) => id === saved);
    if (known) Palette.Select(known);
  } catch {
    // No storage: the default palette.
  }
  paint();
}

export function selectPalette(id: PaletteId): void {
  Palette.Select(id);
  paint();
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Not saved: it holds for this session.
  }
}
