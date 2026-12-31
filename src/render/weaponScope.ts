import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { ShipView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';
import { createWheelSteps, screenToWorld, type Camera, type ZoomDirection } from './camera';
import { formatPlotDistance } from './plot';
import { drawTracks } from './tracks';
import { drawReceiverWarning, drawRwrBearings, ReserveReceiverWarning } from './receiverWarning';
import { ContactLabelLayout } from './ContactLabelLayout';
import type { ContactSelection } from '../game/contactSelection';
import type { TubeGlass } from './TubeGlass';

const FULL_CIRCLE = 2 * Math.PI;
/** The receiver warning sits this far down the scope canvas: below the header that floats over it, px. */
const WARNING_TOP_PX = 36;
/** Room outside the rim for the bearing labels, px. */
const RIM_MARGIN = 16;
/** Top clearance so the 000° bearing label never collides with the floating RANGE control bar at 768p. */
const TOP_RIM_MARGIN = 40;
const HEADING_LENGTH_PX = 19;

function scopeRadius(width: number, height: number): number {
  return Math.min(width / 2 - RIM_MARGIN, height / 2 - TOP_RIM_MARGIN);
}

function drawScale(ctx: CanvasRenderingContext2D, center: Vec2, radius: number, rangeKm: number): void {
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.fillStyle = Palette.Panel;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, FULL_CIRCLE);
  ctx.fill();

  ctx.strokeStyle = Palette.Line;
  ctx.beginPath();
  ctx.moveTo(-radius, 0);
  ctx.lineTo(radius, 0);
  ctx.moveTo(0, -radius);
  ctx.lineTo(0, radius);
  ctx.stroke();

  ctx.font = Typeface.Of(10);
  ctx.fillStyle = Palette.Dim;
  for (let i = 1; i <= 4; i++) {
    const ring = radius * i / 4;
    ctx.strokeStyle = i === 4 ? Palette.Dim : Palette.Edge;
    ctx.beginPath();
    ctx.arc(0, 0, ring, 0, FULL_CIRCLE);
    ctx.stroke();
    if (i === 2 || (radius >= 165 && i < 4)) {
      const offset = ring * Math.SQRT1_2;
      ctx.fillText(formatPlotDistance(rangeKm * i / 4), offset + 2, offset - 2);
    }
  }

  ctx.strokeStyle = Palette.Dim;
  ctx.beginPath();
  for (let degrees = 0; degrees < 360; degrees += 5) {
    const angle = degrees * Math.PI / 180;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    const inner = radius - (degrees % 30 === 0 ? 7 : 3);
    ctx.moveTo(x * inner, y * inner);
    ctx.lineTo(x * radius, y * radius);
  }
  ctx.stroke();

  ctx.fillStyle = Palette.Text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // True bearings every 30°, clockwise from north (000 at the top), instead of compass letters.
  ctx.font = Typeface.Of(10);
  const label = radius + 9;
  for (let bearing = 0; bearing < 360; bearing += 30) {
    const angle = bearing * Math.PI / 180;
    ctx.fillText(String(bearing).padStart(3, '0'), label * Math.sin(angle), -label * Math.cos(angle));
  }
  ctx.restore();
}

interface ScopeControls {
  range: HTMLSelectElement;
  zoomIn: HTMLButtonElement;
  zoomOut: HTMLButtonElement;
  echoes: HTMLButtonElement;
  vectors: HTMLButtonElement;
}

/** The own-ship velocity vector shows where we will be in this many seconds. */
const OWN_VECTOR_S = 600;

/**
 * The course line, as the heading line of a marine radar. The ordered course shows at once: a
 * bright dashed line from our ship to the rim toward the ordered point. The velocity vector (solid,
 * 10 minutes of travel, a cross-tick at its tip) swings round to it as the drive works, as the
 * delta-v marker does on the plot. Without an order the line follows our velocity.
 */
function drawCourseLine(ctx: CanvasRenderingContext2D, center: Vec2, radius: number, kmPerPx: number, view: ShipView,
  ordered: Vec2 | null): void {
  const v = view.own.vel;
  const speed = Math.hypot(v.x, v.y);
  const moving = speed > 1e-4;
  const toOrder = ordered && { x: ordered.x - view.own.pos.x, y: ordered.y - view.own.pos.y };
  const courseAngle = toOrder && Math.hypot(toOrder.x, toOrder.y) > 1 ? Math.atan2(toOrder.y, toOrder.x)
    : moving ? Math.atan2(v.y, v.x) : view.own.heading;
  ctx.save();
  ctx.strokeStyle = Palette.Bright;
  ctx.lineWidth = toOrder ? 1.5 : 1;
  ctx.globalAlpha = toOrder ? 0.9 : 0.5;
  ctx.setLineDash(toOrder ? [8, 5] : [2, 4]);
  ctx.beginPath();
  ctx.moveTo(center.x, center.y);
  ctx.lineTo(center.x + radius * Math.cos(courseAngle), center.y - radius * Math.sin(courseAngle));
  ctx.stroke();
  const vectorPx = Math.min(radius, speed * OWN_VECTOR_S / kmPerPx);
  if (moving && vectorPx > 2) {
    const dx = v.x / speed;
    const dy = -v.y / speed;
    const tip = { x: center.x + vectorPx * dx, y: center.y + vectorPx * dy };
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(center.x, center.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.moveTo(tip.x - 6 * dy, tip.y + 6 * dx);
    ctx.lineTo(tip.x + 6 * dy, tip.y - 6 * dx);
    ctx.stroke();
  }
  ctx.restore();
}

export function createWeaponScope(
  canvas: HTMLCanvasElement, { range, zoomIn, zoomOut, echoes, vectors }: ScopeControls,
  glass: TubeGlass,
  selectAt: (p: Vec2, camera: Camera) => void,
  setCourse: (p: Vec2, camera: Camera) => void = () => {},
) {
  const ctx = canvas.getContext('2d')!;
  let camera: Camera | null = null;
  const layers = { echoes: true, vectors: true };
  for (const [key, button] of [['echoes', echoes], ['vectors', vectors]] as const) {
    button.setAttribute('aria-pressed', String(layers[key]));
    button.addEventListener('click', () => {
      layers[key] = !layers[key];
      button.setAttribute('aria-pressed', String(layers[key]));
    });
  }

  /** A range step clicks (audio/combatSounds.ts). */
  function announceRange(): void {
    globalThis.document?.dispatchEvent(new CustomEvent('scope-range'));
  }

  /**
   * RANGE offers the 1-2-5 series up to the fire-control radar's range, which is always the last step
   * (a series step within a quarter of it is dropped as too close). Rebuilt when that range changes;
   * the selection keeps the nearest range not beyond it.
   */
  function syncRangeOptions(maxKm: number): void {
    if (range.dataset.max === String(maxKm)) return;
    const previous = Number(range.value);
    const steps: number[] = [];
    for (let decade = 100; decade < maxKm; decade *= 10) {
      for (const step of [decade, 2 * decade, 5 * decade]) if (step >= 500 && step < 0.75 * maxKm) steps.push(step);
    }
    steps.push(maxKm);
    range.replaceChildren(...steps.map((km) => new Option(`${km.toLocaleString('en-US')} KM`, String(km))));
    const keep = steps.filter((km) => km <= previous).at(-1) ?? steps[0];
    range.value = String(keep);
    range.dataset.max = String(maxKm);
    syncZoomButtons();
  }

  function syncZoomButtons(): void {
    zoomIn.disabled = range.selectedIndex <= 0;
    zoomOut.disabled = range.selectedIndex >= range.options.length - 1;
  }
  function zoom(direction: ZoomDirection): void {
    const next = range.selectedIndex + (direction === 'in' ? -1 : 1);
    if (next < 0 || next >= range.options.length) return;
    range.selectedIndex = next;
    syncZoomButtons();
    announceRange();
  }
  // The zoom buttons carry the + and - shortcuts: the HUD binds them to the zoom command, which
  // calls zoom() here. A listener of their own would step the range twice per press.
  range.addEventListener('change', () => {
    syncZoomButtons();
    announceRange();
  });
  syncZoomButtons();

  const wheelSteps = createWheelSteps();
  canvas.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.deltaY === 0) return;
    event.preventDefault();
    const step = wheelSteps(event);
    if (step !== 0) zoom(step > 0 ? 'out' : 'in');
  }, { passive: false });

  /** The world point under the pointer, if it is inside the scope's circle. */
  function pointed(event: MouseEvent): Vec2 | null {
    if (!camera) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const point = {
      x: (event.clientX - rect.left) * camera.widthPx / rect.width,
      y: (event.clientY - rect.top) * camera.heightPx / rect.height,
    };
    const radius = scopeRadius(camera.widthPx, camera.heightPx);
    return Math.hypot(point.x - camera.widthPx / 2, point.y - camera.heightPx / 2) <= radius ? screenToWorld(camera, point) : null;
  }
  canvas.addEventListener('click', (event) => {
    if (event.button !== 0 || !camera) return;
    const world = pointed(event);
    if (world) selectAt(world, camera);
  });
  // Right-click on a ranged contact starts pursuit; on empty space steers toward that point without flipping KEEP.
  canvas.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!camera) return;
    const world = pointed(event);
    if (world) setCourse(world, camera);
  });

  return {
    zoom,
    /** `now`: the wall clock, ms. `running`: the dashes of a threat bearing run towards us. */
    draw(view: ShipView, selected: ContactSelection, now: number, running: boolean, ordered: Vec2 | null = null,
        overlay?: (context: CanvasRenderingContext2D, camera: Camera, radius: number, labels: ContactLabelLayout) => void): void {
      const { width, height } = canvas.getBoundingClientRect();
      const radius = scopeRadius(width, height);
      if (radius <= 0) {
        camera = null;
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const pixelsWide = Math.round(width * dpr);
      const pixelsHigh = Math.round(height * dpr);
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      ctx.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
      // No power, no scope: the screen goes dark until the power is back.
      if (glass.Dark) {
        glass.DrawDark(ctx, width, height, now);
        camera = null;
        return;
      }
      ctx.clearRect(0, 0, width, height);

      // WPN is the fire-control radar's display: its widest RANGE is that radar's range.
      syncRangeOptions(view.radar.fireControlRange_km > 0 ? view.radar.fireControlRange_km : view.radar.maxRange_km);
      const rangeKm = Number(range.value);
      camera = { center: { ...view.own.pos }, kmPerPx: rangeKm / radius, widthPx: width, heightPx: height,
        followOffset: { x: 0, y: 0 } };
      const center = { x: width / 2, y: height / 2 };
      drawScale(ctx, center, radius, rangeKm);
      ctx.save();
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius, 0, FULL_CIRCLE);
      ctx.clip();
      const kmPerPx = camera.kmPerPx;
      const labels = new ContactLabelLayout(camera, WARNING_TOP_PX, radius);
      labels.ReserveHeading(center, view.own.heading, HEADING_LENGTH_PX);
      ReserveReceiverWarning(ctx, labels, view, width, WARNING_TOP_PX);
      drawTracks(ctx, camera, view, selected, { ...layers, fans: false, labels }, () => {
        drawCourseLine(ctx, center, radius, kmPerPx, view, ordered);
        drawRwrBearings(ctx, center, view, radius, running ? now : undefined);
        ctx.save();
        ctx.translate(center.x, center.y);
        ctx.rotate(-view.own.heading);
        ctx.strokeStyle = Palette.Bright;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 5, 0, FULL_CIRCLE);
        ctx.moveTo(5, 0);
        ctx.lineTo(HEADING_LENGTH_PX, 0);
        ctx.stroke();
        ctx.restore();
      });
      overlay?.(ctx, camera, radius, labels);
      ctx.restore();
      // Top right, clear of the RADAR / ECHOES / VECTORS keys and below the floating header.
      drawReceiverWarning(ctx, view, width, WARNING_TOP_PX);
      glass.Finish(ctx, width, height, now);
    },
  };
}
