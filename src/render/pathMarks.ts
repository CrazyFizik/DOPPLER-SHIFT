import { TICKS_PER_SECOND } from '../sim/clock';
import type { TrackPoint } from '../sim/rollingTrack';
import type { Vec2 } from '../sim/vec';

const MINUTE_TICKS = 60 * TICKS_PER_SECOND;
const HALF_MINUTE_TICKS = MINUTE_TICKS / 2;
const MAX_TIME_LABELS = 4;

// CSS pixels. A five-character clock takes about 30 px in the plot's 10 px monospace font.
export const DOT_SPACING_PX = 36;
export const LABEL_SPACING_PX = 2 * DOT_SPACING_PX;
export const SHIP_CLEARANCE_PX = 20;

interface PlotSize {
  widthPx: number;
  heightPx: number;
}

interface ClockPoint extends Vec2 {
  tick: number;
}

export interface PathMark extends ClockPoint {
  major: boolean;
  label: string | null;
}

export interface PathClock {
  /** Game clock at the first point, in 1/60 s units. */
  start: number;
  /** Game-clock units per forecast step. */
  step: number;
}

function clockLabel(tick: number): string {
  const minutes = Math.floor(tick / MINUTE_TICKS);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Choose one interval for all visible times, using whole minutes from the 1–2–5 scale. */
function majorInterval(visible: ClockPoint[]): number {
  for (let decade = MINUTE_TICKS; ; decade *= 10) {
    for (const factor of [1, 2, 5]) {
      const interval = decade * factor;
      let count = 0;
      for (const point of visible) {
        if (point.tick % interval === 0) {
          count++;
        }
      }
      if (count <= MAX_TIME_LABELS) {
        return interval;
      }
    }
  }
}

function clearsMarks(point: Vec2, marks: PathMark[], spacing: number): boolean {
  for (const mark of marks) {
    if (Math.hypot(point.x - mark.x, point.y - mark.y) < spacing) {
      return false;
    }
  }
  return true;
}

function byClock(a: PathMark, b: PathMark): number {
  return a.tick - b.tick;
}

/** Mark game-clock intervals, interpolating if the new time grid falls between them. */
export function pathMarks(track: TrackPoint[], toScreen: (p: Vec2) => Vec2, shipPx: Vec2, viewport: PlotSize,
  clock?: PathClock): PathMark[] {
  const visible: ClockPoint[] = [];
  const addVisible = (tick: number, pos: Vec2): void => {
    const screen = toScreen(pos);
    if (screen.x < 0 || screen.y < 0 || screen.x >= viewport.widthPx || screen.y >= viewport.heightPx) return;
    if (Math.hypot(shipPx.x - screen.x, shipPx.y - screen.y) < SHIP_CLEARANCE_PX) return;
    visible.push({ tick, x: screen.x, y: screen.y });
  };
  if (clock && track.length > 1) {
    const first = track[0].tick;
    let mark = (Math.floor(clock.start / HALF_MINUTE_TICKS) + 1) * HALF_MINUTE_TICKS;
    let start = clock.start;
    for (let i = 1; i < track.length; i++) {
      const { tick, pos } = track[i];
      const end = clock.start + (tick - first) * clock.step;
      const previous = track[i - 1].pos;
      for (; mark <= end; mark += HALF_MINUTE_TICKS) {
        const fraction = (mark - start) / (end - start);
        addVisible(mark, mark === end ? pos : {
          x: previous.x + (pos.x - previous.x) * fraction,
          y: previous.y + (pos.y - previous.y) * fraction,
        });
      }
      start = end;
    }
  } else {
    for (let i = 1; i < track.length; i++) {
      const point = track[i];
      if (point.tick % HALF_MINUTE_TICKS === 0) addVisible(point.tick, point.pos);
    }
  }

  const interval = majorInterval(visible);
  const marks: PathMark[] = [];
  // Clock labels have priority at a crossing, even when it returns to a much earlier time.
  for (const point of visible) {
    if (point.tick % interval !== 0 || !clearsMarks(point, marks, LABEL_SPACING_PX)) {
      continue;
    }
    let label: string | null = clockLabel(point.tick);
    // The renderer places the label 5 px right and 4 px above its dot.
    if (point.x + 5 + 6 * label.length > viewport.widthPx || point.y < 14) {
      label = null;
    }
    marks.push({ ...point, major: true, label });
  }
  for (const point of visible) {
    if (point.tick % interval !== interval / 2 || !clearsMarks(point, marks, DOT_SPACING_PX)) {
      continue;
    }
    marks.push({ ...point, major: false, label: null });
  }
  return marks.sort(byClock);
}
