import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { TrackPoint } from '../sim/rollingTrack';
import { appendVisibleLeg, drawTrackExtension, type TrackExtension } from './trackExtension';
import { add, angleOf, fromAngle, length, scale, sub, toBearingDeg, type Vec2 } from '../sim/vec';
import type { WorldView } from '../sim/worldView';
import type { ShipView } from '../sim/ship/view';
import { worldToScreen, type Camera } from './camera';
import { pathMarks, type PathClock, type PathMark } from './pathMarks';
import { ChartCaptions } from './ChartCaptions';
import { ContactLabelLayout } from './ContactLabelLayout';
import { ReserveReceiverWarning } from './receiverWarning';
import { drawTracks, nameExposureRings } from './tracks';
import type { ContactSelection } from '../game/contactSelection';

const distanceNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
/** Velocity vector shows where the ship will be in this many seconds. */
const VELOCITY_LEAD_S = 60;
const EstimateKey = { left: 7, bottom: 8, width: 57, height: 16 } as const;

export function formatPlotDistance(km: number): string {
  return km < 1 ? `${distanceNumber.format(km * 1000)} M` : `${distanceNumber.format(km)} KM`;
}

/** Grid interval: at least four squares across the shorter side, rounded down to a 1–2–5 step. */
export function gridSpacingKm(cam: Camera): number {
  const wantedKm = (Math.max(1, Math.min(cam.widthPx, cam.heightPx)) * cam.kmPerPx) / 4;
  // Rounded down, so the shorter side holds at least four squares (at most ten).
  const decade = 10 ** Math.floor(Math.log10(wantedKm));
  if (wantedKm >= 5 * decade) return 5 * decade;
  if (wantedKm >= 2 * decade) return 2 * decade;
  return decade;
}

/** The grid lines on the screen: the spacing, the sector's origin and the numbers of the first and last lines. */
function gridLines(cam: Camera) {
  const spacing = gridSpacingKm(cam);
  const step = spacing / cam.kmPerPx;
  const o = worldToScreen(cam, { x: 0, y: 0 });
  return {
    spacing, step, o, firstX: Math.ceil(-o.x / step), lastX: Math.floor((cam.widthPx - o.x) / step),
    firstY: Math.ceil(-o.y / step), lastY: Math.floor((cam.heightPx - o.y) / step),
  };
}

/**
 * A sparse square Cartesian grid fixed to the sector (north up, lines through the sector origin):
 * it does not move with the ship, so the ship's motion reads against it.
 */
function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera): void {
  const { step, o, firstX, lastX, firstY, lastY } = gridLines(cam);
  ctx.lineWidth = 1;
  ctx.strokeStyle = Palette.Line;
  ctx.beginPath();
  for (let i = firstX; i <= lastX; i++) {
    const x = Math.round(o.x + i * step) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cam.heightPx);
  }
  for (let j = firstY; j <= lastY; j++) {
    const y = Math.round(o.y + j * step) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(cam.widthPx, y);
  }
  ctx.stroke();
}

/**
 * Sector coordinates along the bottom and left edges. They are written last, in the room that everything else has
 * left: a number under a key or through a name says nothing.
 */
function drawGridNumbers(ctx: CanvasRenderingContext2D, cam: Camera, layout: ContactLabelLayout): void {
  const { spacing, step, o, firstX, lastX, firstY, lastY } = gridLines(cam);
  ctx.save();
  ctx.font = Typeface.Of(11);
  ctx.fillStyle = Palette.Dim;
  const write = (value: number, x: number, y: number) => {
    const text = distanceNumber.format(value);
    const width = Math.ceil(ctx.measureText?.(text)?.width ?? text.length * 6.6);
    const box = layout.PlaceFirst([{ x, y }], width);
    if (box) ctx.fillText(text, box.x, box.y + box.h - 3);
  };
  for (let j = firstY; j <= lastY; j++) write(j === 0 ? 0 : -j * spacing, 4, o.y + j * step - 15);
  for (let i = firstX; i <= lastX; i++) write(i * spacing, o.x + i * step + 3, cam.heightPx - 17);
  ctx.restore();
}

/** Draw the line and clock dots under the contacts. Reserve the text for the remaining gaps. */
function drawPath(ctx: CanvasRenderingContext2D, cam: Camera, path: TrackPoint[], shipPx: Vec2, clock?: PathClock): PathMark[] {
  if (path.length < 2) return [];
  ctx.strokeStyle = Palette.Text;
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < path.length; i++) {
    const s = worldToScreen(cam, path[i].pos);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  }
  ctx.stroke();

  ctx.fillStyle = Palette.Text;
  const marks = pathMarks(path, (p) => worldToScreen(cam, p), shipPx, cam, clock);
  for (const m of marks) {
    ctx.globalAlpha = m.major ? 0.9 : 0.45;
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.major ? 2.5 : 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  return marks;
}

/** A dot can clear the ship while its clock would still cross the hull or heading line. */
function DrawPathLabels(ctx: CanvasRenderingContext2D, layout: ContactLabelLayout, marks: PathMark[], shipPx: Vec2): void
{
    if (!marks.length) return;
    layout.Reserve(shipPx, SHIP_ICON.axis_px, false);
    ctx.save();
    ctx.font = Typeface.Of(10);
    ctx.fillStyle = Palette.Text;
    ctx.globalAlpha = 0.9;
    for (const mark of marks)
    {
        if (!mark.label) continue;
        const width = Math.ceil(ctx.measureText?.(mark.label)?.width ?? mark.label.length * 6);
        const box = layout.PlaceTime(mark, width);
        if (box) ctx.fillText(mark.label, box.x, box.y + box.h - 3);
    }
    ctx.restore();
}

function drawTarget(ctx: CanvasRenderingContext2D, cam: Camera, target: Vec2): void {
  const s = worldToScreen(cam, target);
  ctx.strokeStyle = Palette.White;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
  ctx.moveTo(s.x - 10, s.y - 10);
  ctx.lineTo(s.x + 10, s.y + 10);
  ctx.moveTo(s.x + 10, s.y - 10);
  ctx.lineTo(s.x - 10, s.y + 10);
  ctx.stroke();
}

/** Route: the legs still to fly, as a faint line, and every route point as a numbered square. */
function drawRoute(ctx: CanvasRenderingContext2D, cam: Camera, from: Vec2, route: { points: Vec2[]; index: number; finished: boolean }): void {
  ctx.strokeStyle = Palette.White;
  ctx.globalAlpha = 0.25;
  ctx.setLineDash([3, 5]);
  ctx.beginPath();
  let previous = from;
  for (let i = route.finished ? route.points.length : route.index; i < route.points.length; i++) {
    const next = route.points[i];
    appendVisibleLeg(ctx, cam, previous, next);
    previous = next;
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = Typeface.Of(10);
  route.points.forEach((p, i) => {
    const s = worldToScreen(cam, p);
    ctx.globalAlpha = route.finished || i < route.index ? 0.3 : 0.9;
    ctx.strokeRect(s.x - 4, s.y - 4, 8, 8);
    ctx.fillStyle = Palette.White;
    ctx.fillText(String(i + 1), s.x + 7, s.y + 12);
  });
  ctx.globalAlpha = 1;
}

/** Own-ship icon on the plot, px: hull circle radius and heading line length from the centre. */
const SHIP_ICON = { radius_px: 6, axis_px: 21 } as const;

function drawShip(ctx: CanvasRenderingContext2D, cam: Camera, w: WorldView): void {
  const s = worldToScreen(cam, w.own.pos);
  const nose = fromAngle(w.own.heading);
  // Screen y is flipped relative to world y.
  const dir = { x: nose.x, y: -nose.y };

  // Velocity vector: position in VELOCITY_LEAD_S seconds.
  const lead = worldToScreen(cam, add(w.own.pos, scale(w.own.vel, VELOCITY_LEAD_S)));
  ctx.strokeStyle = Palette.Blue;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(s.x, s.y);
  ctx.lineTo(lead.x, lead.y);
  ctx.stroke();

  // Drive flame behind the hull, proportional to throttle.
  const throttle = w.throttle;
  if (throttle > 0) {
    ctx.strokeStyle = Palette.Amber;
    ctx.lineWidth = 3;
    ctx.beginPath();
    const aft = SHIP_ICON.radius_px + 1;
    ctx.moveTo(s.x - dir.x * aft, s.y - dir.y * aft);
    ctx.lineTo(s.x - dir.x * (aft + 16 * throttle), s.y - dir.y * (aft + 16 * throttle));
    ctx.stroke();
  }
  // The vernier exhaust points opposite the delivered force, independently of the nose.
  const jet = w.actualVernierThrust;
  if (jet && (jet.x !== 0 || jet.y !== 0)) {
    const magnitude = length(jet);
    const originX = s.x - (SHIP_ICON.radius_px + 1) * jet.x / magnitude;
    const originY = s.y + (SHIP_ICON.radius_px + 1) * jet.y / magnitude;
    ctx.strokeStyle = Palette.White;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(originX, originY);
    ctx.lineTo(originX - 12 * jet.x, originY + 12 * jet.y);
    ctx.stroke();
  }

  // Hull: circle plus heading line (the ship's axis).
  ctx.strokeStyle = Palette.Bright;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(s.x, s.y, SHIP_ICON.radius_px, 0, Math.PI * 2);
  ctx.moveTo(s.x + dir.x * SHIP_ICON.radius_px, s.y + dir.y * SHIP_ICON.radius_px);
  ctx.lineTo(s.x + dir.x * SHIP_ICON.axis_px, s.y + dir.y * SHIP_ICON.axis_px);
  ctx.stroke();
}

/** Draws the tactical plotter. The context must already be scaled to CSS pixels. */
export function drawPlot(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  w: ShipView,
  path: TrackPoint[],
  target: Vec2 | null,
  route: { points: Vec2[]; index: number; finished: boolean } | null = null,
  extension: TrackExtension | null = null,
  selected: ContactSelection = null,
  pathClock?: PathClock,
  drawChartLayers?: (captions: ChartCaptions, labels: ContactLabelLayout) => void,
  labelTop_px = 0,
): ContactLabelLayout {
  ctx.fillStyle = Palette.Ground;
  ctx.fillRect(0, 0, cam.widthPx, cam.heightPx);
  drawGrid(ctx, cam);
  if (route) drawRoute(ctx, cam, w.own.pos, route);
  const end = path.at(-1);
  let showEstimateKey = false;
  if (extension && end) {
    ctx.save();
    ctx.strokeStyle = Palette.Text;
    ctx.globalAlpha = 0.66;
    ctx.lineWidth = 1;
    ctx.setLineDash([9, 5]);
    showEstimateKey = drawTrackExtension(ctx, cam, end.pos, extension);
    ctx.restore();
  }
  const shipPx = worldToScreen(cam, w.own.pos);
  const marks = drawPath(ctx, cam, path, shipPx, pathClock);
  const labels = new ContactLabelLayout(cam, labelTop_px);
  labels.ReserveHeading(shipPx, w.own.heading, SHIP_ICON.axis_px);
  ReserveReceiverWarning(ctx, labels, w, undefined, labelTop_px + 7);
  if (showEstimateKey) labels.ReserveBox(EstimateKey.left, cam.heightPx - EstimateKey.bottom - EstimateKey.height,
    EstimateKey.width, EstimateKey.height);
  const captions = new ChartCaptions();
  drawTracks(ctx, cam, w, selected, { echoes: true, vectors: true, fans: false, labels }, () => {
    if (target) drawTarget(ctx, cam, target);
    drawShip(ctx, cam, w);
    drawChartLayers?.(captions, labels);
  });
  captions.Draw(ctx, labels);
  nameExposureRings(ctx, cam, w, labels);
  DrawPathLabels(ctx, labels, marks, shipPx);
  drawGridNumbers(ctx, cam, labels);
  if (showEstimateKey) drawEstimateKey(ctx, cam.heightPx);
  return labels;
}

/** Live cursor preview line while PLOT or COURSE tool is active on NAV. */
export function drawCursorPreview(ctx: CanvasRenderingContext2D, cam: Camera, from: Vec2, to: Vec2, tool: 'plot' | 'course'): void {
  const start = worldToScreen(cam, from);
  const end = worldToScreen(cam, to);
  const offset = sub(to, from);
  const dist = length(offset);
  if (dist < 1e-3) return;
  const bearing = String(Math.round(toBearingDeg(angleOf(offset))) % 360).padStart(3, '0');
  ctx.save();
  ctx.strokeStyle = Palette.White;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeRect(end.x - 4, end.y - 4, 8, 8);
  ctx.font = Typeface.Of(11);
  ctx.fillStyle = Palette.White;
  ctx.fillText(`${tool === 'plot' ? '+' : ''}${bearing}° / ${formatPlotDistance(dist)}`, end.x + 9, end.y - 6);
  ctx.restore();
}

function drawEstimateKey(ctx: CanvasRenderingContext2D, height: number): void {
  const top = height - EstimateKey.bottom - EstimateKey.height;
  const y = top + 9;
  ctx.save();
  ctx.fillStyle = Palette.Ground;
  ctx.fillRect(EstimateKey.left, top, EstimateKey.width, EstimateKey.height);
  ctx.strokeStyle = Palette.Text;
  ctx.fillStyle = Palette.Text;
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 1;
  ctx.setLineDash([9, 5]);
  ctx.beginPath();
  ctx.moveTo(11, y);
  ctx.lineTo(34, y);
  ctx.stroke();
  ctx.font = Typeface.Of(10);
  ctx.fillText('EST', 40, y + 3);
  ctx.restore();
}
