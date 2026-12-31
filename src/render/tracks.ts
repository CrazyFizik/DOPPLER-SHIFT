// Tracks on the plotter: a symbol's shape and colour show observed affiliation; a bearing's colour
// shows the sensor that gives it (SOURCE_COLORS). The contact table gives Vr. The plot includes
// the selected track's uncertainty, bearing sectors and fading radar echo trails. Everything comes
// from the ShipView: the plot shows no truth.
import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import type { ShipView, TrackView } from '../sim/ship/view';

import { CONTACT_COLORS, CONTACT_MARKS, ContactSymbol } from '../game/ContactSymbol';
import { add, fromAngle, length, type Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { ContactLabelLayout } from './ContactLabelLayout';
import { appendVisibleLeg, strokeVisibleCirclePx, strokeVisibleSegmentPx } from './trackExtension';
import { plottableTrack, type ContactSelection } from '../game/contactSelection';
import { contactIdentity } from '../game/contactIdentity';
import { BearingInk } from '../game/BearingInk';
import { IncomingRound } from '../game/IncomingRound';
import { InformationLadder } from '../sim/sensors/InformationLadder';
import { SensorTuning } from '../sim/sensors/SensorTuning';
import { eStandardIdentity, eTrackMode, eTrackSource, eTrackStatus, eAssessment, eEmitterKind } from '../sim/sensors/enums';

/** A matured track's velocity vector points this far ahead, s (ten game minutes). */
const VECTOR_LEAD_S = 600;
const ECHO_STYLE = {
  core_px: 5, halo_px: 18, nearHalo_px: 24,
  peak: 0.45, coreGain: 0.88, haloGain: 0.34, nearHaloGain: 0.28,
  crowdGain: 0.42,
  haloStart_kmPerPx: 8, haloZoomStops: 2,
} as const;

/**
 * Shape and colour identify affiliation. Stroke width, vectors and crosses show how the
 * position is held. Only a last known point (DATUM) dims the symbol and its caption.
 */
export const SYMBOLS = {
  /** Half-size of a contact symbol, px. */
  size_px: 9,
  /** The same for a decoy, a rock or a nameless fragment. */
  inert_px: 4,
  /** Extra room between a selected symbol and its corner brackets. */
  bracketGap_px: 6,
  /** A thin dark edge separates glyphs from crossing vectors without hiding the chart. */
  captionStroke_px: 2,
  /** Opacity of an unselected historical bearing, before age fading. */
  dim: 0.55,
  /** A weapon's arrowhead: nose and tail from its centre, and the ring round the one that arrives first, with the swing of its pulse. */
  weapon_px: 13, weaponTail_px: 8, ring_px: 17, ringPulse_px: 2,
  /** History dots behind a DR cross: they span the same time as a TRK vector, so the two compare. */
  historyDots: 3,
} as const;

/** One diagonal across a symbol, rising to the right (−1) or falling (1). */
function drawStroke(ctx: CanvasRenderingContext2D, p: Vec2, size: number, fall: 1 | -1): void {
  ctx.beginPath();
  ctx.moveTo(p.x - size, p.y - fall * size);
  ctx.lineTo(p.x + size, p.y + fall * size);
  ctx.stroke();
}

/** A diagonal cross: a position no sensor holds (DR, DATUM). */
function drawCross(ctx: CanvasRenderingContext2D, p: Vec2, size: number): void {
  ctx.beginPath();
  ctx.moveTo(p.x - size, p.y - size);
  ctx.lineTo(p.x + size, p.y + size);
  ctx.moveTo(p.x + size, p.y - size);
  ctx.lineTo(p.x - size, p.y + size);
  ctx.stroke();
}

export { CONTACT_COLORS } from '../game/ContactSymbol';

/**
 * Magenta and violet distinguish the two bearing sources without implying an affiliation.
 * The colours also separate the rays from warning lines, task marks and the ship's vectors.
 */
export const SOURCE_COLORS = {
  get [eTrackSource.Esm](): string { return Palette.Magenta; },
  get [eTrackSource.Infrared](): string { return Palette.Violet; },
} satisfies Readonly<Partial<Record<eTrackSource, string>>>;

/** The colour of a contact's bearing line: its sensor's, ESM first; the affiliation colour if neither holds it. */
export function bearingColor(track: Pick<TrackView, 'sources'>, relation: eStandardIdentity): string {
  if (track.sources.includes(eTrackSource.Esm)) return SOURCE_COLORS[eTrackSource.Esm];
  if (track.sources.includes(eTrackSource.Infrared)) return SOURCE_COLORS[eTrackSource.Infrared];
  return CONTACT_COLORS[relation];
}

export function drawSymbol(ctx: CanvasRenderingContext2D, p: Vec2, affiliation: eStandardIdentity, size: number): void {
  ctx.beginPath();
  const shape = CONTACT_MARKS[affiliation];
  if (shape === '○') {
    ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
  } else if (shape === '△') {
    ctx.moveTo(p.x, p.y - size);
    ctx.lineTo(p.x + size, p.y + size);
    ctx.lineTo(p.x - size, p.y + size);
    ctx.closePath();
  } else if (shape === '◇') {
    ctx.moveTo(p.x, p.y - size);
    ctx.lineTo(p.x + size, p.y);
    ctx.lineTo(p.x, p.y + size);
    ctx.lineTo(p.x - size, p.y);
    ctx.closePath();
  } else {
    ctx.rect(p.x - size, p.y - size, 2 * size, 2 * size);
  }
  ctx.stroke();
}

function drawEllipse(ctx: CanvasRenderingContext2D, cam: Camera, track: TrackView, p: Vec2): void {
  // As wide as the mark can be off, along and across the line of sight the error is held on (fixed in space between
  // looks), grown by what the track lost since its last plot.
  const growth = Math.max(0, track.uncertainty - Math.hypot(track.errAlong, track.errCross));
  const along = CmsTuning.ErrorSigmas * (track.errAlong + growth) / cam.kmPerPx;
  const across = CmsTuning.ErrorSigmas * (track.errCross + growth) / cam.kmPerPx;
  if (along < 2 && across < 2) return;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, Math.max(along, 1), Math.max(across, 1), -(track.errAxis ?? track.bearing), 0, Math.PI * 2);
  ctx.stroke();
}

function trackLabel(track: TrackView): string {
  let text = `T${String(track.number).padStart(2, '0')}`;
  if (track.activeEmitters?.includes(eEmitterKind.Jammer)) text += ' JAM';
  const identity = contactIdentity(track);
  return text + (identity ? ` ${identity.compact}` : '');
}

function bearingReach(cam: Camera, origin: Vec2): number {
  return Math.hypot(cam.center.x - origin.x, cam.center.y - origin.y) + Math.hypot(cam.widthPx, cam.heightPx) * cam.kmPerPx;
}

/** One bearing lifetime of chart history, under live ink. No current sector or edge marker. */
function drawLastBearing(ctx: CanvasRenderingContext2D, cam: Camera, track: TrackView, selected: boolean): void {
  const fade = BearingInk.History(track);
  if (!(fade > 0)) return;
  const origin = track.origin;
  ctx.save();
  ctx.globalAlpha = (selected ? 1 : SYMBOLS.dim) * fade;
  ctx.strokeStyle = CONTACT_COLORS[eStandardIdentity.Unknown];
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.setLineDash([3, 6]);
  ctx.beginPath();
  appendVisibleLeg(ctx, cam, origin, add(origin, fromAngle(track.bearing, bearingReach(cam, origin))));
  ctx.stroke();
  ctx.restore();
}

/** The CMS publishes a sector covering the observation cell and the uncertainty of the line. */
function drawBearing(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, track: TrackView,
  layout: ContactLabelLayout | null = null, fan = true): void {
  const selected = layout !== null;
  const origin = view.own.pos;
  const reach = bearingReach(cam, origin);
  const from = worldToScreen(cam, origin);
  const spread = track.bearingHalfWidth ?? Math.min(Math.PI, 2 * track.errCross);
  // The selected line keeps its full ink: the captain asked to see it.
  const lit = BearingInk.Live(track) * (selected ? 1 : BearingInk.Signal(track));
  ctx.save();
  if (selected || fan && BearingInk.Heard(track)) {
    ctx.globalAlpha = (selected ? 0.26 : 0.12) * lit;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    // Canvas Y points down. A sector stays on the correct side beyond a half-plane.
    ctx.arc(from.x, from.y, reach / cam.kmPerPx, -track.bearing - spread, -track.bearing + spread);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = (selected ? 1 : 0.6) * lit;
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.setLineDash(selected ? [] : [6, 4]);
  ctx.beginPath();
  appendVisibleLeg(ctx, cam, origin, add(origin, fromAngle(track.bearing, reach)));
  ctx.stroke();
  if (selected) {
    // The label follows the visible line as the chart pans. Its placement is purely typographic.
    const along = (cam.center.x - origin.x) * Math.cos(track.bearing) + (cam.center.y - origin.y) * Math.sin(track.bearing);
    const near = Math.min(cam.widthPx, cam.heightPx) * cam.kmPerPx / 5;
    const at = worldToScreen(cam, add(origin, fromAngle(track.bearing, Math.max(near, along))));
    ctx.font = Typeface.Of(11, true);
    const label = `${trackLabel(track)} BEARING ONLY`;
    if (layout.Visible(at)) {
      const box = layout.PlaceBearing(at, ctx.measureText(label).width);
      if (box) ctx.fillText(label, box.x, box.y + box.h - 3);
    }
  }
  ctx.restore();
}

function drawTrack(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, track: TrackView, vectors: boolean,
  overlay: ContactOverlay, selected = false, fan = true): void {
  if (!plottableTrack(track)) return;
  ctx.save();
  const symbol = new ContactSymbol(track, view.identity.side);
  const relation = symbol.Affiliation;
  ctx.strokeStyle = symbol.Color;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = 1.5;
  if (track.pos === null) {
    ctx.strokeStyle = ctx.fillStyle = bearingColor(track, relation);
    drawBearing(ctx, cam, view, track, null, fan);
    ctx.restore();
    return;
  }
  const p = worldToScreen(cam, track.pos);
  // A tentative track is a single plot so far: it shows as that raw plot, not as a symbol.
  if (track.status === eTrackStatus.Tentative) {
    ctx.restore();
    return;
  }
  const mode = track.mode ?? (track.status === eTrackStatus.Coasting ? eTrackMode.DeadReckoning : eTrackMode.Tracking);
  const brightness = ContactSymbol.Opacity(mode);
  ctx.globalAlpha = brightness;
  // A ship out of the fight keeps its outline. An inert contact cannot acquire a vessel vector.
  const dead = track.assessment === eAssessment.Mia || track.assessment === eAssessment.Kia || !!track.wreck;
  // A round nobody holds is a bare cross like any other contact.
  const weapon = !dead && mode !== eTrackMode.DeadReckoning && IncomingRound.IsWeapon(track);
  const speed = length(track.vel);
  const motion = track.mature && speed > 0 && InformationLadder.Speed(speed, track.velocitySigma) !== null;
  const liveRange = (mode === eTrackMode.Acquiring || mode === eTrackMode.Tracking)
    && !dead && !track.inert;
  // A short label: the number and the identity only (mode, sources and age are on the contact
  // card). The label queue resolves text collisions in priority order.
  const label = (tag?: string) => {
    let text = trackLabel(track);
    if (tag) text += ` ${tag}`;
    const distance = Math.hypot(track.pos!.x - view.own.pos.x, track.pos!.y - view.own.pos.y);
    overlay.Queue({ text, at: p, relation, alpha: ctx.globalAlpha, selected, live: liveRange, weapon, mode, distance, number: track.number });
  };
  // The strokes of MIL-STD-2525 in the colour of the side: one for a ship put out of action, two for one
  // seen to blow up. A bare cross is something else: nobody holds the contact (DR, DATUM). A HIT is not
  // marked: the burst shows it, and the contact card says so.
  if (dead) {
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    drawSymbol(ctx, p, relation, SYMBOLS.size_px);
    const s = SYMBOLS.size_px + 3;
    drawStroke(ctx, p, s, -1);
    if (track.assessment === eAssessment.Kia) drawStroke(ctx, p, s, 1);
    label(track.assessment === eAssessment.Kia ? 'KIA' : undefined);
    ctx.restore();
    return;
  }
  if (track.inert) {
    ctx.lineWidth = 1.5;
    drawSymbol(ctx, p, relation, SYMBOLS.inert_px);
    if (selected) label();
    ctx.restore();
    return;
  }
  if (mode === eTrackMode.Datum) {
    drawDatum(ctx, cam, track, p, selected);
    label();
    ctx.restore();
    return;
  }
  if (weapon) {
    // Until its course is known it is taken to come straight at us.
    const course = motion ? track.vel : { x: view.own.pos.x - track.pos.x, y: view.own.pos.y - track.pos.y };
    fillArrowhead(ctx, p, Math.atan2(course.y, course.x), SYMBOLS.weapon_px, SYMBOLS.weaponTail_px);
    if (selected) {
      ctx.globalAlpha = 0.45;
      drawEllipse(ctx, cam, track, p);
      ctx.globalAlpha = brightness;
    }
    label();
    ctx.restore();
    return;
  }
  if (mode === eTrackMode.DeadReckoning) {
    // The cross marks the shared estimate. Plot only the part actually dead-reckoned on a resolved course.
    drawCross(ctx, p, SYMBOLS.size_px * 0.8);
    const interval = VECTOR_LEAD_S / SYMBOLS.historyDots;
    const elapsed = motion && track.sinceRange !== undefined && Number.isFinite(track.sinceRange) ? track.sinceRange : 0;
    for (let k = 1; k <= SYMBOLS.historyDots && k * interval <= elapsed; k++) {
      const back = -interval * k;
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
  if (mode === eTrackMode.Passive && selected) {
    // Held by a bearing: a faint line from our ship to the contact says so. For the selected one alone.
    const from = worldToScreen(cam, view.own.pos);
    ctx.globalAlpha = 0.3;
    ctx.strokeStyle = bearingColor(track, relation);
    ctx.setLineDash([4, 6]);
    strokeVisibleSegmentPx(ctx, cam, from, p);
    ctx.setLineDash([]);
    ctx.strokeStyle = symbol.Color;
  }
  if (!liveRange) {
    ctx.globalAlpha = brightness;
    ctx.lineWidth = 2.2;
    drawSymbol(ctx, p, relation, SYMBOLS.size_px);
  }
  ctx.lineWidth = 1.5;
  if (liveRange && firm && vectors && motion) {
    // The tracker's prediction: where the contact will be in VECTOR_LEAD_S (an ARPA vector).
    // The plot and the bridge card require the same speed precision.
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
 * A DATUM: a diagonal cross at the last position fading with its age. The card gives the time. For the selected
 * one the furthest-on circle: the dashed edge of where the contact could be by now (drawn for one
 * only, or a field of old echoes would fill the plot with circles).
 */
function drawDatum(ctx: CanvasRenderingContext2D, cam: Camera, track: TrackView, p: Vec2, selected: boolean): void {
  const fade = Math.max(0, 1 - track.age / CmsTuning.Lost_s);
  ctx.globalAlpha *= fade;
  ctx.lineWidth = 1.5;
  drawCross(ctx, p, SYMBOLS.size_px * 0.8);
  const radius = CmsTuning.ErrorSigmas * track.uncertainty / cam.kmPerPx;
  if (selected && radius > SYMBOLS.size_px) {
    ctx.setLineDash([8, 6]);
    strokeVisibleCirclePx(ctx, cam, p, radius);
    ctx.setLineDash([]);
  }
}

interface ContactMark {
  at: Vec2; relation: eStandardIdentity; text: string; alpha: number;
  selected: boolean; live: boolean; weapon: boolean; mode: eTrackMode; distance: number; number: number;
}

/** One frame per station. Keep the small, bright outlines separate from long lines and area fills. */
class ContactOverlay
{
    private static readonly AcquiringWidth = 2;
    private static readonly TrackingWidth = 3;
    private readonly _marks: ContactMark[] = [];
    private readonly _layout: ContactLabelLayout;

    public constructor(layout: ContactLabelLayout)
    {
        this._layout = layout;
    }

    public Queue(mark: ContactMark): void
    {
        if (mark.alpha === 0) return;
        this._layout.Reserve(mark.at, SYMBOLS.size_px + (mark.selected ? SYMBOLS.bracketGap_px : 0));
        this._marks.push(mark);
    }

    public DrawLabels(ctx: CanvasRenderingContext2D): void
    {
        if (!this._marks.length) return;
        ctx.save();
        ctx.font = Typeface.Of(12, true);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        this._marks.sort((a, b) => Number(b.selected) - Number(a.selected)
            || Number(b.live) - Number(a.live)
            || Number(b.live && b.mode === eTrackMode.Tracking) - Number(a.live && a.mode === eTrackMode.Tracking)
            || b.alpha - a.alpha
            || Number(b.relation === eStandardIdentity.Hostile) - Number(a.relation === eStandardIdentity.Hostile)
            || a.distance - b.distance || a.number - b.number);
        for (const label of this._marks)
        {
            if (!this._layout.Visible(label.at)) continue;
            const width = Math.ceil(ctx.measureText?.(label.text)?.width ?? label.text.length * 7.2);
            const radius = SYMBOLS.size_px + (label.selected ? SYMBOLS.bracketGap_px : 0);
            const box = this._layout.Place(label.at, radius, width, label.selected);
            if (!box) continue;
            ctx.fillStyle = CONTACT_COLORS[label.relation];
            ctx.globalAlpha = label.alpha;
            if (box.leader)
            {
                const right = box.x > label.at.x;
                const below = box.y > label.at.y;
                ctx.strokeStyle = ctx.fillStyle;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(label.at.x + (right ? radius : -radius), label.at.y + (below ? radius : -radius));
                ctx.lineTo(right ? box.x : box.x + box.w, box.y + box.h / 2);
                ctx.stroke();
            }
            const baseline = box.y + box.h - 3;
            ctx.lineJoin = 'round';
            ctx.lineWidth = SYMBOLS.captionStroke_px;
            ctx.strokeStyle = Palette.Ground;
            ctx.strokeText?.(label.text, box.x, baseline);
            ctx.fillText(label.text, box.x, baseline);
        }
        ctx.restore();
    }

    public DrawHighlights(ctx: CanvasRenderingContext2D, cam: Camera): void
    {
        if (!this._marks.length) return;
        ctx.save();
        ctx.lineJoin = 'miter';
        const margin = SYMBOLS.size_px + ContactOverlay.TrackingWidth;
        const scale = ctx.getTransform?.()?.a || 1;
        for (const mode of [eTrackMode.Acquiring, eTrackMode.Tracking])
        {
            const width = mode === eTrackMode.Tracking ? ContactOverlay.TrackingWidth : ContactOverlay.AcquiringWidth;
            const pixels = Math.max(1, Math.round(width * scale));
            const offset = pixels % 2 / 2;
            const size = Math.round(SYMBOLS.size_px * scale) / scale;
            // Within a mode draw the selected mark last even when its label was the only one that fit.
            for (let i = this._marks.length - 1; i >= 0; i--)
            {
                const mark = this._marks[i];
                if (!mark.live || mark.weapon || mark.mode !== mode) continue;
                const { at, relation } = mark;
                if (at.x < -margin || at.y < -margin || at.x > cam.widthPx + margin || at.y > cam.heightPx + margin) continue;
                // Centre odd and even strokes on the pixel grid. Keep actual positions for picking.
                const centre = { x: (Math.round(at.x * scale - offset) + offset) / scale,
                    y: (Math.round(at.y * scale - offset) + offset) / scale };
                ctx.strokeStyle = CONTACT_COLORS[relation];
                ctx.globalAlpha = mark.alpha;
                ctx.lineWidth = pixels / scale;
                drawSymbol(ctx, centre, relation, size);
            }
        }
        ctx.restore();
    }
}

/** Only raw echoes have a luminous skirt. Live contact outlines stay sharp. */
class EchoLayer
{
  public static Draw(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView): void
  {
    if (view.plots.length === 0) return;
    const style = ECHO_STYLE;
    const zoom = Math.max(0, Math.min(1, Math.log2(style.haloStart_kmPerPx / cam.kmPerPx) / style.haloZoomStops));
    const halo = style.halo_px + (style.nearHalo_px - style.halo_px) * zoom;
    const haloGain = style.haloGain + (style.nearHaloGain - style.haloGain) * zoom;
    const radius = halo / 2;
    const brush = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    brush.addColorStop(0, Palette.Echo);
    brush.addColorStop(0.45, Palette.Fade(Palette.Echo, 0.44));
    brush.addColorStop(1, Palette.Fade(Palette.Echo, 0));

    // World-anchored bins keep the same neighbours while panning. Count
    // remaining light, so an expiring trail cannot dim a fresh return.
    const cell = style.core_px * cam.kmPerPx;
    const stride = Math.ceil((cam.widthPx + halo) / style.core_px) + 2;
    const light = new Map<number, number>();
    const visible = [];
    for (const plot of view.plots)
    {
      const ageGain = 1 - plot.age / SensorTuning.radar.afterglow_s;
      if (ageGain <= 0) continue;
      const { x, y } = worldToScreen(cam, plot.pos);
      if (x < -radius || y < -radius || x > cam.widthPx + radius || y > cam.heightPx + radius) continue;
      const bin = Math.floor(plot.pos.x / cell) + stride * Math.floor(plot.pos.y / cell);
      light.set(bin, (light.get(bin) ?? 0) + ageGain);
      visible.push({ x, y, bin, ageGain });
    }
    for (const { x, y, bin, ageGain } of visible)
    {
      const neighbours = light.get(bin)! - ageGain;
      const glow = style.peak * ageGain / (1 + style.crowdGain * neighbours);
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = brush;
      ctx.globalAlpha = glow * haloGain;
      ctx.fillRect(-radius, -radius, halo, halo);
      ctx.fillStyle = Palette.Echo;
      ctx.globalAlpha = glow * style.coreGain;
      ctx.fillRect(-style.core_px / 2, -style.core_px / 2, style.core_px, style.core_px);
      ctx.restore();
    }
  }
}

/**
 * Our exposure. While our radar transmits: the range at which this frame sees a hull like ours in
 * profile half the time, and the far range at which every ESM hears it. Always: the range at which
 * an IRST sees our heat half the time. No moving beam.
 */
function exposureRings(view: ShipView): readonly (readonly [number, string, string])[] {
  const rings: [number, string, string][] = [];
  if (view.radar.on && view.radar.sees_km !== undefined && view.radar.heard_km !== undefined) {
    rings.push([view.radar.sees_km, Palette.Echo, 'RADAR SEES'], [view.radar.heard_km, Palette.Amber, 'RADAR HEARD']);
  }
  if (view.irSeen_km !== undefined && view.irSeen_km > 0) rings.push([view.irSeen_km, Palette.Violet, 'IR SEEN']);
  return rings;
}

function drawExposureRings(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView): void {
  const rings = exposureRings(view);
  if (rings.length === 0) return;
  const c = worldToScreen(cam, view.own.pos);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.35;
  ctx.setLineDash([10, 6]);
  for (const [range, colour] of rings) {
    ctx.strokeStyle = colour;
    strokeVisibleCirclePx(ctx, cam, c, range / cam.kmPerPx);
  }
  ctx.restore();
}

/** Each ring is named where its line has room for the words, after every other caption: over or under it, at the top or at the bottom. */
export function nameExposureRings(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, layout: ContactLabelLayout): void {
  const c = worldToScreen(cam, view.own.pos);
  ctx.save();
  ctx.font = Typeface.Of(10);
  ctx.globalAlpha = 0.6;
  for (const [range, colour, caption] of exposureRings(view)) {
    const r = range / cam.kmPerPx;
    const width = Math.ceil(ctx.measureText?.(caption)?.width ?? caption.length * 6);
    const box = layout.PlaceFirst([-r - 16, -r + 2, r + 2, r - 16].map(dy => ({ x: c.x + 4, y: c.y + dy })), width);
    if (!box) continue;
    ctx.fillStyle = colour;
    ctx.fillText(caption, box.x, box.y + box.h - 3);
  }
  ctx.restore();
}

/** A filled arrowhead along `heading`, `nose` and `tail` px from its centre. */
function fillArrowhead(ctx: CanvasRenderingContext2D, p: Vec2, heading: number, nose: number, tail: number): void {
  ctx.beginPath();
  ctx.moveTo(p.x + nose * Math.cos(heading), p.y - nose * Math.sin(heading));
  ctx.lineTo(p.x + tail * Math.cos(heading + 2.5), p.y - tail * Math.sin(heading + 2.5));
  ctx.lineTo(p.x + tail * Math.cos(heading - 2.5), p.y - tail * Math.sin(heading - 2.5));
  ctx.closePath();
  ctx.fill();
}

/** A slow pulsing ring marks the weapon that will arrive first. */
function drawIncoming(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, now = performance.now()): void {
  const number = IncomingRound.Nearest(view);
  const track = number === null ? undefined : view.tracks.find(item => item.number === number);
  if (!track?.pos) return;
  const p = worldToScreen(cam, track.pos);
  ctx.save();
  ctx.strokeStyle = new ContactSymbol(track, view.identity.side).Color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(p.x, p.y, SYMBOLS.ring_px + SYMBOLS.ringPulse_px * Math.sin(now / 1000 * 2 * Math.PI), 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Our torpedoes: small arrowheads along their velocity, brighter once the seeker is open. */
function drawTorpedoes(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, selected: ContactSelection): void {
  ctx.save();
  ctx.fillStyle = CONTACT_COLORS.OwnTorpedo;
  for (const torpedo of view.torpedoes) {
    const p = worldToScreen(cam, torpedo.pos);
    const heading = Math.atan2(torpedo.vel.y, torpedo.vel.x);
    ctx.globalAlpha = torpedo.seekerOn ? 1 : 0.7;
    // About the size of a contact symbol, so a salvo reads at a glance.
    fillArrowhead(ctx, p, heading, 11, 6.5);
    if (selected?.kind === 'ownTorpedo' && selected.number === torpedo.launchNumber) {
      ctx.font = Typeface.Of(11);
      ctx.fillText(`OWN W${String(torpedo.launchNumber).padStart(2, '0')}`, p.x + 12, p.y - 12);
    }
  }
  ctx.restore();
}

/** `fans`: the sectors of every bearing. Without them only the selected one shows how wide it is. */
export interface TrackLayers { echoes: boolean; vectors: boolean; fans?: boolean; labels?: ContactLabelLayout }
const ALL_LAYERS: TrackLayers = { echoes: true, vectors: true };

export function drawTracks(ctx: CanvasRenderingContext2D, cam: Camera, view: ShipView, selected: ContactSelection = null,
  layers: TrackLayers = ALL_LAYERS, drawStationLayers?: () => void): void {
  drawExposureRings(ctx, cam, view);
  if (layers.echoes) EchoLayer.Draw(ctx, cam, view);
  for (const track of view.tracks) {
    if (track.status === eTrackStatus.Lost) drawLastBearing(ctx, cam, track,
      selected?.kind === 'track' && selected.number === track.number);
  }
  const selectedTrack = selected?.kind === 'track'
    ? view.tracks.find(track => track.number === selected.number && plottableTrack(track)) : undefined;
  const layout = layers.labels ?? new ContactLabelLayout(cam);
  layout.Reserve(worldToScreen(cam, view.own.pos), SYMBOLS.size_px, false);
  for (const item of view.torpedoes) layout.Reserve(worldToScreen(cam, item.pos), 11, false);
  const overlay = new ContactOverlay(layout);
  for (const track of view.tracks) {
    if (track !== selectedTrack || track.pos) drawTrack(ctx, cam, view, track, layers.vectors, overlay, track === selectedTrack, layers.fans ?? true);
  }
  if (selectedTrack?.pos === null) {
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = bearingColor(selectedTrack, new ContactSymbol(selectedTrack, view.identity.side).Affiliation);
    drawBearing(ctx, cam, view, selectedTrack, layout);
    ctx.restore();
  }
  drawIncoming(ctx, cam, view);
  if (view.torpedoes.length > 0) drawTorpedoes(ctx, cam, view, selected);
  drawStationLayers?.();
  overlay.DrawLabels(ctx);
  overlay.DrawHighlights(ctx, cam);
  const chosen = selected?.kind === 'ownTorpedo'
    ? view.torpedoes.find(torpedo => torpedo.launchNumber === selected.number) : selectedTrack;
  if (chosen?.pos) {
    const color = selectedTrack ? new ContactSymbol(selectedTrack, view.identity.side).Color : CONTACT_COLORS.OwnTorpedo;
    drawSelectionBrackets(ctx, worldToScreen(cam, chosen.pos), color);
  }
}

/** NAV fleet reports use the same selection corners as contacts on the two plots. */
export function drawSelectionBrackets(ctx: CanvasRenderingContext2D, p: Vec2, color: string): void
{
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    const outer = SYMBOLS.size_px + SYMBOLS.bracketGap_px;
    const inner = SYMBOLS.size_px;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]])
    {
        ctx.beginPath();
        ctx.moveTo(p.x + sx * outer, p.y + sy * inner);
        ctx.lineTo(p.x + sx * outer, p.y + sy * outer);
        ctx.lineTo(p.x + sx * inner, p.y + sy * outer);
        ctx.stroke();
    }
    ctx.restore();
}
