// The sector chart on the NAV plot (game/sectorMap.ts): trade lanes as faint dashed lines, and each
// base as a station mark in its holder's colour, with its own size drawn to scale once it is
// larger than the mark. Bases are charted places, not sensor contacts: they show at any range.
import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import type { CeresChart } from '../game/ceres/CeresChart';
import { CERES } from '../game/ceres/tuning';
import { eBaseKind, eCaption } from '../game/enums';
import type { Base, SectorMap } from '../game/sectorMap';
import type { IChartEntry } from '../sim/sensors/picture/ChartedIdentity';
import { eStandardIdentity, eCategory } from '../sim/sensors/enums';
import { relationTo } from '../sim/ship/registry';
import { eSide } from '../sim/ship/enums';
import { worldToScreen, type Camera } from './camera';
import type { ChartCaptions } from './ChartCaptions';
import { strokeVisibleCirclePx, strokeVisibleSegmentPx } from './trackExtension';
import { CONTACT_COLORS } from './tracks';

/** A base's colour on the plot and its card: the holder's affiliation colour. */
export const baseColor = (base: Pick<Base, 'side'>): string => CONTACT_COLORS[relationTo(eSide.Blue, base.side)];

/** Half the mark's size by kind, px: the bigger the installation, the bigger the mark. */
const MARK_PX: Readonly<Record<eBaseKind, number>> = {
  [eBaseKind.FleetBase]: 9, [eBaseKind.NavalBase]: 7, [eBaseKind.Outpost]: 5, [eBaseKind.Port]: 7,
};

/**
 * The station mark: a square (a fleet base doubles it), a port with a bar across, an outpost
 * with a dot. Unlike every contact symbol and the service points' crossed square.
 */
function drawMark(ctx: CanvasRenderingContext2D, x: number, y: number, kind: eBaseKind): void {
  const h = MARK_PX[kind];
  ctx.strokeRect(x - h, y - h, 2 * h, 2 * h);
  if (kind === eBaseKind.FleetBase) ctx.strokeRect(x - h + 3, y - h + 3, 2 * h - 6, 2 * h - 6);
  if (kind === eBaseKind.Port) {
    ctx.beginPath();
    ctx.moveTo(x - h, y);
    ctx.lineTo(x + h, y);
    ctx.stroke();
  }
  if (kind === eBaseKind.Outpost || kind === eBaseKind.NavalBase) {
    ctx.beginPath();
    ctx.arc(x, y, kind === eBaseKind.Outpost ? 1.5 : 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * `selected`: the selected base's id. `dock`: our anchorage's dock circle (hold inside it, slow,
 * to be restocked), drawn dashed round its base as the tenders' rendezvous are.
 */
export function drawSectorChart(ctx: CanvasRenderingContext2D, cam: Camera, map: SectorMap, captions: ChartCaptions, selected: number | null = null,
  dock: { base: number; radius_km: number } | null = null, charted: readonly IChartEntry[] = [], ceres?: CeresChart, showChartLines = true): void {
  ctx.save();
  if (ceres) {
    const center = worldToScreen(cam, ceres.Center);
    if (showChartLines) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = Palette.Edge;
      for (const orbit of ceres.Orbits) strokeVisibleCirclePx(ctx, cam, center, orbit.Radius_km / cam.kmPerPx);
    }
    const disk = CERES.radius / cam.kmPerPx;
    ctx.fillStyle = Palette.Line;
    ctx.beginPath();
    ctx.arc(center.x, center.y, disk, 0, Math.PI * 2);
    ctx.fill();
    captions.Add('1 CERES', center, disk, Palette.Text, eCaption.Place);
  }
  if (showChartLines) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = CONTACT_COLORS[eStandardIdentity.Neutral];
    ctx.globalAlpha = 0.14;
    ctx.setLineDash([6, 8]);
    for (const lane of map.lanes) {
      const a = worldToScreen(cam, map.bases[lane.from].pos);
      const b = worldToScreen(cam, map.bases[lane.to].pos);
      strokeVisibleSegmentPx(ctx, cam, a, b);
    }
    ctx.setLineDash([]);
  }
  ctx.font = Typeface.Of(11, true);
  ctx.lineWidth = 1.5;
  for (const base of map.bases) {
    const c = worldToScreen(cam, base.pos);
    const color = baseColor(base);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    // The installation itself, once it is wider than its mark.
    const r = base.radius_km / cam.kmPerPx;
    if (r > MARK_PX[base.kind]) {
      ctx.globalAlpha = 0.18;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.6;
      ctx.stroke();
    }
    if (dock && (dock.base === base.id || ceres && base.side === eSide.Neutral) && (showChartLines || base.id === selected)) {
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([3, 5]);
      strokeVisibleCirclePx(ctx, cam, c, Math.max(8, dock.radius_km / cam.kmPerPx));
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 0.9;
    drawMark(ctx, c.x, c.y, base.kind);
    // A station and its navigation aid share a single label. Expand it only on selection.
    const beacon = base.id === selected && charted.some(entry => entry.category === eCategory.Beacon
      && entry.pos.x === base.pos.x && entry.pos.y === base.pos.y);
    const label = base.name.toUpperCase() + (beacon ? ' NAV' : '');
    captions.Add(label, c, Math.max(r, MARK_PX[base.kind]), color, base.id === selected ? eCaption.Selected : eCaption.Place);
    if (base.id === selected) {
      // Selection brackets, as round a selected contact.
      const s = Math.max(r, MARK_PX[base.kind]) + 6;
      const k = 5;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.moveTo(c.x + sx * s, c.y + sy * (s - k));
        ctx.lineTo(c.x + sx * s, c.y + sy * s);
        ctx.lineTo(c.x + sx * (s - k), c.y + sy * s);
      }
      ctx.stroke();
    }
  }
  for (const entry of charted) {
    if (entry.category !== eCategory.JammerBuoy) continue;
    const c = worldToScreen(cam, entry.pos);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = CONTACT_COLORS[relationTo(eSide.Blue, entry.side)];
    ctx.fillText(entry.category, c.x, c.y);
  }
  ctx.restore();
}
