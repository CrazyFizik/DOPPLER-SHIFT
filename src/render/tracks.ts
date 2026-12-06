// Tracks on the plotter: a symbol's shape and colour show observed affiliation; a bearing's colour
// shows the sensor that gives it (SOURCE_COLORS). The contact table gives Vr. The plot includes
// the selected track's uncertainty, bearing sectors and fading radar echo trails. Everything comes
// from the ShipView: the plot shows no truth.
import type { ShipView, TrackView } from '../sim/ship/view';

import { trackRelation } from '../sim/ship/registry';
import { add, fromAngle, type Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { appendVisibleLeg } from './trackExtension';
import type { ContactSelection } from '../game/contactSelection';
import { SENSOR_TUNING } from '../sim/sensors/tuning';
import { eTrackMode, eTrackSource, eTrackStatus, eAssessment, eEmitterKind } from '../sim/sensors/enums';
import { eRelation } from '../sim/ship/enums';

/** A matured track's velocity vector points this far ahead, s (ten game minutes). */
const VECTOR_LEAD_S = 600;
const ECHO_STYLE = {
  core_px: 5, halo_px: 10, nearHalo_px: 14,
  coreGain: 0.9, haloGain: 0.23, nearHaloGain: 0.17,
  haloStart_kmPerPx: 8, haloZoomStops: 2,
} as const;

/**
 * How reliability reads on the plot (instrument-ui §1.1): shape and colour carry affiliation;
 * brightness and the vector carry how well a sensor holds the contact. Pixel sizes are typography.
 */
export const SYMBOLS = {
  /** Half-size of a contact symbol, px. */
  size_px: 9,
  /** Opacity of a contact held only by its bearing (PSV) or no longer held (DR, DATUM). */
  dim: 0.55,
  /** History dots behind a DR cross: they span the same time as a TRK vector, so the two compare. */
  historyDots: 3,
} as const;

/** A diagonal cross: a position no sensor holds (DR, DATUM). */
function drawCross(ctx: CanvasRenderingContext2D, p: Vec2, size: number): void {
  ctx.beginPath();
  ctx.moveTo(p.x - size, p.y - size);
  ctx.lineTo(p.x + size, p.y + size);
  ctx.moveTo(p.x + size, p.y - size);
  ctx.lineTo(p.x - size, p.y + size);
  ctx.stroke();
}

export const CONTACT_COLORS = {
  [eRelation.Hostile]: '#ff766d', [eRelation.Friendly]: '#78b5ff', [eRelation.Neutral]: '#d8dadd', [eRelation.Unknown]: '#83a48b', ownTorpedo: '#ffd36a',
} as const satisfies Record<eRelation | 'ownTorpedo', string>;

/**
 * Bearing colours by the sensor that gives them (docs/_doppler_shift/sensors/instrument-ui.md,
 * plot colours). Only ESM (magenta) and infrared (violet) give bearings; radar and passive radar
 * give ranges and draw no line of their own. Both stay at least ΔE 38 (CIELAB) from every other
 * plot colour: contact affiliations, RWR lines, task marks, our ship, its vectors and its flame.
 */
export const SOURCE_COLORS = { [eTrackSource.Esm]: '#ff4fd8', [eTrackSource.Infrared]: '#a98bff' } as const satisfies Partial<Record<eTrackSource, string>>;

/** The colour of a contact's bearing line: its sensor's, ESM first; the affiliation colour if neither holds it. */
export function bearingColor(track: Pick<TrackView, 'sources'>, relation: eRelation): string {
  if (track.sources.includes(eTrackSource.Esm)) return SOURCE_COLORS[eTrackSource.Esm];
  if (track.sources.includes(eTrackSource.Infrared)) return SOURCE_COLORS[eTrackSource.Infrared];
  return CONTACT_COLORS[relation];
}

function symbolPath(ctx: CanvasRenderingContext2D, p: Vec2, shape: eRelation, size: number): void {
  ctx.beginPath();
  if (shape === eRelation.Friendly) {
    ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
  } else if (shape === eRelation.Neutral) {
    ctx.moveTo(p.x, p.y - size);
    ctx.lineTo(p.x + size, p.y + size);
    ctx.lineTo(p.x - size, p.y + size);
    ctx.closePath();
  } else if (shape === eRelation.Hostile) {
    ctx.moveTo(p.x, p.y - size);
    ctx.lineTo(p.x + size, p.y);
    ctx.lineTo(p.x, p.y + size);
    ctx.lineTo(p.x - size, p.y);
    ctx.closePath();
  } else {
    ctx.rect(p.x - size, p.y - size, 2 * size, 2 * size);
  }
}

export function drawSymbol(ctx: CanvasRenderingContext2D, p: Vec2, shape: eRelation, size: number): void {
  symbolPath(ctx, p, shape, size);
  ctx.stroke();
}

function drawEllipse(ctx: CanvasRenderingContext2D, cam: Camera, track: TrackView, p: Vec2): void {
  // Two sigma along and across the line of sight, grown by what the track lost since its last plot.
  const growth = Math.max(0, track.uncertainty - Math.hypot(track.errAlong, track.errCross));
  const along = 2 * (track.errAlong + growth) / cam.kmPerPx;
  const across = 2 * (track.errCross + growth) / cam.kmPerPx;
  if (along < 2 && across < 2) return;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, Math.max(along, 1), Math.max(across, 1), -track.bearing, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * A bearing-only track: a steady sector of ±2σ with its centre line, drawn from our ship as it is
 * now. A bearing is taken from where the ship was at the plot, but a contact that has no range is
 * far away, so the direction is the same; drawn from the old position, the line's foot would hop
 * behind a moving ship at every new plot.
 */
function drawBearing(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, track: TrackView, selected: boolean): void {
  const origin = view.own.pos;
  const offsetX = cam.center.x - origin.x;
  const offsetY = cam.center.y - origin.y;
  const reach = Math.hypot(offsetX, offsetY) + Math.hypot(cam.widthPx, cam.heightPx) * cam.kmPerPx;
  const from = worldToScreen(cam, origin);
  const edge = (offset: number): Vec2 => worldToScreen(cam, add(origin, fromAngle(track.bearing + offset, reach)));
  const spread = 2 * track.errCross;
  // Like a phosphor: a line lit by one stray intercept is faint, a held one full (§5.3, glow).
  const lit = selected || track.glow === undefined ? 1
    : Math.max(0.2, Math.min(1, track.glow / SENSOR_TUNING.tracker.centroid.confirm));
  ctx.save();
  ctx.globalAlpha = (selected ? 0.26 : 0.12) * lit;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  const left = edge(-spread);
  const right = edge(spread);
  ctx.lineTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = (selected ? 1 : 0.6) * lit;
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.setLineDash(selected ? [] : [6, 4]);
  ctx.beginPath();
  appendVisibleLeg(ctx, cam, origin, add(origin, fromAngle(track.bearing, reach)));
  ctx.stroke();
  if (selected) {
    // The label follows the visible line as the chart pans. Its placement is purely typographic.
    const along = offsetX * Math.cos(track.bearing) + offsetY * Math.sin(track.bearing);
    const near = Math.min(cam.widthPx, cam.heightPx) * cam.kmPerPx / 5;
    const at = worldToScreen(cam, add(origin, fromAngle(track.bearing, Math.max(near, along))));
    ctx.font = 'bold 11px monospace';
    const label = `T${String(track.number).padStart(2, '0')} · BEARING ONLY`;
    if (at.x >= 0 && at.x <= cam.widthPx && at.y >= 0 && at.y <= cam.heightPx) {
      ctx.fillText(label, Math.max(3, Math.min(at.x + 6, cam.widthPx - ctx.measureText(label).width - 3)),
        Math.max(14, Math.min(at.y - 6, cam.heightPx - 3)));
    }
  }
  ctx.restore();
}

function drawTrack(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, track: TrackView, vectors: boolean, selected = false): void {
  ctx.save();
  const relation = trackRelation(view.identity.side, track);
  ctx.strokeStyle = CONTACT_COLORS[relation];
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = 1.5;
  if (track.pos === null) {
    ctx.strokeStyle = ctx.fillStyle = bearingColor(track, relation);
    drawBearing(ctx, cam, view, track, false);
    ctx.restore();
    return;
  }
  const p = worldToScreen(cam, track.pos);
  // A tentative track is a single plot so far: it shows as that raw plot, not as a symbol.
  if (track.status === eTrackStatus.Tentative) {
    ctx.restore();
    return;
  }
  // A forgotten contact is gone from the plot.
  if (track.status === eTrackStatus.Lost) {
    ctx.restore();
    return;
  }
  const mode = track.mode ?? (track.status === eTrackStatus.Coasting ? eTrackMode.DeadReckoning : eTrackMode.Tracking);
  // A short label: the number and the identity only (mode, sources and age are on the contact
  // card); KIA says so. Labels are placed after every symbol, so none covers another.
  const label = (tag?: string) => {
    let text = `T${String(track.number).padStart(2, '0')}`;
    if (track.emitter === eEmitterKind.Jammer) text += ' JAM';
    // A current IFF reply; else the hull its fingerprint names ("?" until firm); else the last reply (*).
    if (track.iff) text += ` ${track.iff.prefix} ${track.iff.pennant}`;
    else if (track.hull) text += ` ${track.hull.pennant}${track.hullSure ? '' : '?'}`;
    else if (track.lastIff) text += ` ${track.lastIff.pennant}*`;
    if (tag) text += ` ${tag}`;
    const distance = Math.hypot(track.pos!.x - view.own.pos.x, track.pos!.y - view.own.pos.y);
    queueLabel(text, p, String(ctx.fillStyle), ctx.globalAlpha,
      (selected ? 4 : 0) + (relation === eRelation.Hostile ? 2 : 0) + (mode === eTrackMode.DeadReckoning || mode === eTrackMode.Datum ? -1 : 0) + 1 / (1 + distance));
  };
  // KIA (MIL-STD-2525 "destroyed"): the symbol gives way to a cross, like a datum: nothing to fight.
  if (track.assessment === eAssessment.Kia) {
    ctx.globalAlpha = SYMBOLS.dim;
    ctx.lineWidth = 2;
    drawCross(ctx, p, SYMBOLS.size_px);
    label('KIA');
    ctx.restore();
    return;
  }
  if (mode === eTrackMode.Datum) {
    drawDatum(ctx, cam, track, p, selected);
    ctx.restore();
    return;
  }
  if (mode === eTrackMode.DeadReckoning) {
    // A virtual target: a cross moving with the last velocity, dots where it was dead-reckoned.
    ctx.globalAlpha = SYMBOLS.dim;
    drawCross(ctx, p, SYMBOLS.size_px * 0.8);
    for (let k = 1; k <= SYMBOLS.historyDots; k++) {
      const back = -VECTOR_LEAD_S * k / SYMBOLS.historyDots;
      const q = worldToScreen(cam, add(track.pos, { x: track.vel.x * back, y: track.vel.y * back }));
      ctx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
    }
    // Its error only when selected: dozens of growing ellipses of things no sensor holds would bury the plot.
    if (selected) {
      ctx.setLineDash([2, 3]);
      drawEllipse(ctx, cam, track, p);
    }
    label();
    ctx.restore();
    return;
  }
  const firm = mode === eTrackMode.Tracking;
  if (mode === eTrackMode.Passive) {
    // Held by a bearing: a faint line from our ship to the contact says so.
    const from = worldToScreen(cam, view.own.pos);
    ctx.globalAlpha = 0.3;
    ctx.strokeStyle = bearingColor(track, relation);
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = CONTACT_COLORS[relation];
  }
  const liveRange = (mode === eTrackMode.Acquiring || firm) && track.assessment !== eAssessment.Mia;
  const brightness = liveRange ? (firm ? 1 : 0.9) : SYMBOLS.dim;
  symbolPath(ctx, p, relation, SYMBOLS.size_px);
  if (liveRange) {
    ctx.globalAlpha = firm ? 0.2 : 0.13;
    ctx.lineWidth = firm ? 5.5 : 4.5;
    ctx.stroke();
  }
  ctx.globalAlpha = brightness;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  // MIA (MIL-STD-2525 "damaged"): one slash across the symbol. A HIT is not marked: the burst
  // shows it, and the contact card says so.
  if (track.assessment === eAssessment.Mia) {
    const s = SYMBOLS.size_px + 3;
    ctx.beginPath();
    ctx.moveTo(p.x - s, p.y + s);
    ctx.lineTo(p.x + s, p.y - s);
    ctx.stroke();
  }
  ctx.lineWidth = 1.5;
  if (firm && vectors && track.mature) {
    // The tracker's prediction: where the contact will be in VECTOR_LEAD_S (an ARPA vector).
    // Only a tracked contact has one: ACQ has not settled its velocity, PSV has no range on it.
    const lead = worldToScreen(cam, add(track.pos, { x: track.vel.x * VECTOR_LEAD_S, y: track.vel.y * VECTOR_LEAD_S }));
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(lead.x, lead.y);
    ctx.stroke();
  }
  if (selected) {
    ctx.globalAlpha = 0.45;
    drawEllipse(ctx, cam, track, p);
  }
  ctx.globalAlpha = brightness;
  label();
  ctx.restore();
}

/**
 * A DATUM: no point any more. A diagonal cross that stays on the place of last range, labelled
 * with the datum time, fading out over the time the ship remembers a contact. For the selected
 * one the furthest-on circle: the dashed edge of where the contact could be by now (drawn for one
 * only, or a field of old echoes would fill the plot with circles).
 */
function drawDatum(ctx: CanvasRenderingContext2D, cam: Camera, track: TrackView, p: Vec2, selected: boolean): void {
  const fade = Math.max(0, 1 - track.age / SENSOR_TUNING.tracker.lost_s);
  ctx.globalAlpha = SYMBOLS.dim * fade;
  ctx.lineWidth = 1.5;
  drawCross(ctx, p, SYMBOLS.size_px * 0.8);
  const radius = track.uncertainty / cam.kmPerPx;
  if (selected && radius > SYMBOLS.size_px) {
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // The datum time is on the contact card; the plot keeps the number only.
  queueLabel(`T${String(track.number).padStart(2, '0')}`, p, String(ctx.fillStyle), ctx.globalAlpha, (selected ? 4 : 0) - 1);
}

interface QueuedLabel { text: string; at: Vec2; color: string; alpha: number; priority: number }
let queuedLabels: QueuedLabel[] = [];

/** A track label to place once every symbol is drawn. */
function queueLabel(text: string, at: Vec2, color: string, alpha: number, priority: number): void {
  queuedLabels.push({ text, at: { ...at }, color, alpha, priority });
}

/**
 * Place the queued labels, the most important first (selected, hostile, nearest), each beside its
 * symbol; one that would cover a label already placed is left out.
 */
function flushLabels(ctx: CanvasRenderingContext2D): void {
  const alpha = ctx.globalAlpha;
  ctx.font = 'bold 12px monospace';
  // A monospace character is 0.6 em wide: the width needs no measuring.
  const charPx = 12 * 0.6;
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  for (const label of queuedLabels.sort((a, b) => b.priority - a.priority)) {
    const box = { x: label.at.x + SYMBOLS.size_px + 3, y: label.at.y - SYMBOLS.size_px - 14, w: label.text.length * charPx, h: 13 };
    if (placed.some((other) => box.x < other.x + other.w && other.x < box.x + box.w && box.y < other.y + other.h && other.y < box.y + box.h)) continue;
    placed.push(box);
    ctx.fillStyle = label.color;
    ctx.globalAlpha = label.alpha;
    ctx.fillText(label.text, box.x, box.y + box.h - 1);
  }
  ctx.globalAlpha = alpha;
  queuedLabels = [];
}

/** Raw radar plots, true and false alike, fading over the afterglow. */
function drawPlots(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView): void {
  if (view.plots.length === 0) return;
  const afterglow = SENSOR_TUNING.radar.afterglow_s;
  const style = ECHO_STYLE;
  const zoom = Math.max(0, Math.min(1, Math.log2(style.haloStart_kmPerPx / cam.kmPerPx) / style.haloZoomStops));
  const halo = style.halo_px + (style.nearHalo_px - style.halo_px) * zoom;
  const haloGain = style.haloGain + (style.nearHaloGain - style.haloGain) * zoom;
  ctx.save();
  ctx.fillStyle = '#7dff9a';
  for (const plot of view.plots) {
    const p = worldToScreen(cam, plot.pos);
    const glow = 0.65 * Math.max(0, 1 - plot.age / afterglow);
    ctx.globalAlpha = glow * haloGain;
    ctx.fillRect(p.x - halo / 2, p.y - halo / 2, halo, halo);
    ctx.globalAlpha = glow * style.coreGain;
    ctx.fillRect(p.x - style.core_px / 2, p.y - style.core_px / 2, style.core_px, style.core_px);
  }
  ctx.restore();
}

/**
 * While our radar transmits: the range at which this frame sees a hull like ours in profile half
 * the time, and the far range at which every ESM hears it. No moving beam.
 */
function drawRadarRings(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView): void {
  if (!view.radar.on || view.radar.sees_km === undefined || view.radar.heard_km === undefined) return;
  const c = worldToScreen(cam, view.own.pos);
  const rings: [number, string, string][] = [
    [view.radar.sees_km, '#7dff9a', 'RADAR SEES'],
    [view.radar.heard_km, '#ff8a6a', 'RADAR HEARD'],
  ];
  ctx.save();
  ctx.font = '10px monospace';
  for (const [range, colour, caption] of rings) {
    const r = range / cam.kmPerPx;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.globalAlpha = 0.35;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.6;
    ctx.fillText(caption, c.x + 4, c.y - r - 4);
  }
  ctx.restore();
}

/** Our torpedoes: small arrowheads along their velocity, brighter once the seeker is open. */
function drawTorpedoes(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, selected: ContactSelection): void {
  ctx.save();
  ctx.fillStyle = CONTACT_COLORS.ownTorpedo;
  for (const torpedo of view.torpedoes) {
    const p = worldToScreen(cam, torpedo.pos);
    const heading = Math.atan2(torpedo.vel.y, torpedo.vel.x);
    ctx.globalAlpha = torpedo.seekerOn ? 1 : 0.7;
    ctx.beginPath();
    // Our torpedoes: an arrowhead about the size of a contact symbol, so a salvo reads at a glance.
    ctx.moveTo(p.x + 11 * Math.cos(heading), p.y - 11 * Math.sin(heading));
    ctx.lineTo(p.x + 6.5 * Math.cos(heading + 2.5), p.y - 6.5 * Math.sin(heading + 2.5));
    ctx.lineTo(p.x + 6.5 * Math.cos(heading - 2.5), p.y - 6.5 * Math.sin(heading - 2.5));
    ctx.closePath();
    ctx.fill();
    if (selected?.kind === 'ownTorpedo' && selected.number === torpedo.launchNumber) {
      ctx.font = '11px monospace';
      ctx.fillText(`OWN W${String(torpedo.launchNumber).padStart(2, '0')}`, p.x + 12, p.y - 12);
    }
  }
  ctx.restore();
}

export interface TrackLayers { echoes: boolean; vectors: boolean }
const ALL_LAYERS: TrackLayers = { echoes: true, vectors: true };

export function drawTracks(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, selected: ContactSelection = null,
  layers: TrackLayers = ALL_LAYERS): void {
  drawRadarRings(ctx, cam, view);
  if (layers.echoes) drawPlots(ctx, cam, view);
  const selectedTrack = selected?.kind === 'track' ? view.tracks.find(track => track.number === selected.number) : undefined;
  queuedLabels = [];
  for (const track of view.tracks) {
    if (track !== selectedTrack || track.pos) drawTrack(ctx, cam, view, track, layers.vectors, track === selectedTrack);
  }
  flushLabels(ctx);
  if (selectedTrack?.pos === null) {
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = bearingColor(selectedTrack, trackRelation(view.identity.side, selectedTrack));
    drawBearing(ctx, cam, view, selectedTrack, true);
    ctx.restore();
  }
  if (view.torpedoes.length > 0) drawTorpedoes(ctx, cam, view, selected);
  const chosen = selected?.kind === 'ownTorpedo'
    ? view.torpedoes.find(torpedo => torpedo.launchNumber === selected.number) : selectedTrack;
  if (chosen?.pos) {
    // Selection brackets around the selected contact.
    const p = worldToScreen(cam, chosen.pos);
    ctx.save();
    ctx.strokeStyle = selectedTrack ? CONTACT_COLORS[trackRelation(view.identity.side, selectedTrack)] : CONTACT_COLORS.ownTorpedo;
    ctx.lineWidth = 1.5;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      const outer = SYMBOLS.size_px + 6;
      const inner = SYMBOLS.size_px;
      ctx.moveTo(p.x + sx * outer, p.y + sy * inner);
      ctx.lineTo(p.x + sx * outer, p.y + sy * outer);
      ctx.lineTo(p.x + sx * inner, p.y + sy * outer);
      ctx.stroke();
    }
    ctx.restore();
  }
}
