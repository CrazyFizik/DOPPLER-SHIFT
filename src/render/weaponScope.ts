import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { ShipView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';
import { createWheelSteps, screenToWorld, type Camera, type ZoomDirection } from './camera';
import { formatPlotDistance } from './plot';
import { drawTracks, nameExposureRings } from './tracks';
import { drawReceiverWarning, drawRwrBearings, ReserveReceiverWarning } from './receiverWarning';
import { ContactLabelLayout } from './ContactLabelLayout';
import type { ContactSelection } from '../game/contactSelection';
import type { TubeGlass } from './TubeGlass';
import { OwnVector, type IOwnMotion } from './OwnVector';
import { ScopeBezel } from './ScopeBezel';

const FULL_CIRCLE = 2 * Math.PI;
/** The receiver warning sits this far down the scope canvas: below the header that floats over it, px. */
const WARNING_TOP_PX = 36;
/** Room outside the rim for the bearings and the course number, px. */
const RIM_MARGIN = 38;
/** Top clearance so the 000° bearing label never collides with the floating RANGE control bar at 768p. */
const TOP_RIM_MARGIN = 40;
const HEADING_LENGTH_PX = 19;

function scopeRadius(width: number, height: number): number {
  return Math.min(width / 2 - RIM_MARGIN, height / 2 - TOP_RIM_MARGIN);
}

/** Draws the rings and returns the places of their numbers, so that no contact caption is written over them. */
function drawScale(ctx: CanvasRenderingContext2D, center: Vec2, radius: number, rangeKm: number): { x: number; y: number; w: number; h: number }[] {
  const numbers: { x: number; y: number; w: number; h: number }[] = [];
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
      const text = formatPlotDistance(rangeKm * i / 4);
      ctx.fillText(text, offset + 2, offset - 2);
      numbers.push({ x: center.x + offset + 2, y: center.y + offset - 12, w: ctx.measureText?.(text)?.width ?? text.length * 6, h: 12 });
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

  ctx.restore();
  return numbers;
}

interface ScopeControls {
  range: HTMLSelectElement;
  zoomIn: HTMLButtonElement;
  zoomOut: HTMLButtonElement;
  echoes: HTMLButtonElement;
  vectors: HTMLButtonElement;
}

export function createWeaponScope(
  canvas: HTMLCanvasElement, { range, zoomIn, zoomOut, echoes, vectors }: ScopeControls,
  glass: TubeGlass,
  selectAt: (p: Vec2, camera: Camera) => void,
  /** `pace`: the velocity under the pointer, in cruise speeds (OwnVector.Pick). */
  setCourse: (p: Vec2, camera: Camera, pace: Vec2) => void = () => {},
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

  /** The pointer inside the scope's circle: its offset from the middle, px, and the world point under it. */
  function pointed(event: MouseEvent): { x: number; y: number; radius: number; world: Vec2 } | null {
    if (!camera) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const point = {
      x: (event.clientX - rect.left) * camera.widthPx / rect.width,
      y: (event.clientY - rect.top) * camera.heightPx / rect.height,
    };
    const radius = scopeRadius(camera.widthPx, camera.heightPx);
    const x = point.x - camera.widthPx / 2;
    const y = point.y - camera.heightPx / 2;
    return Math.hypot(x, y) <= radius ? { x, y, radius, world: screenToWorld(camera, point) } : null;
  }
  canvas.addEventListener('click', (event) => {
    if (event.button !== 0 || !camera) return;
    const at = pointed(event);
    if (at) selectAt(at.world, camera);
  });
  // Right-click on a ranged contact starts pursuit. On empty space it sets course and speed: TV ends under the pointer.
  canvas.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!camera) return;
    const at = pointed(event);
    if (at) setCourse(at.world, camera, OwnVector.Pick(at.x, at.y, at.radius));
  });

  return {
    zoom,
    /** `now`: the wall clock, ms. `running`: the dashes of a threat bearing run towards us. */
    draw(view: ShipView, selected: ContactSelection, now: number, running: boolean, motion: IOwnMotion,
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
      const numbers = drawScale(ctx, center, radius, rangeKm);
      ctx.save();
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius, 0, FULL_CIRCLE);
      ctx.clip();
      const labels = new ContactLabelLayout(camera, WARNING_TOP_PX, radius);
      for (const { x, y, w, h } of numbers) labels.ReserveBox(x, y, w, h);
      labels.ReserveHeading(center, view.own.heading, HEADING_LENGTH_PX);
      ReserveReceiverWarning(ctx, labels, view, width, WARNING_TOP_PX);
      drawTracks(ctx, camera, view, selected, { ...layers, fans: false, labels }, () => {
        OwnVector.Draw(ctx, center, radius, view.own, motion);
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
      nameExposureRings(ctx, camera, view, labels);
      overlay?.(ctx, camera, radius, labels);
      ctx.restore();
      new ScopeBezel(center, radius).Draw(ctx, view, motion, width, height);
      // Top right, clear of the RADAR / ECHOES / VECTORS keys and below the floating header.
      drawReceiverWarning(ctx, view, width, WARNING_TOP_PX);
      glass.Finish(ctx, width, height, now);
    },
  };
}
