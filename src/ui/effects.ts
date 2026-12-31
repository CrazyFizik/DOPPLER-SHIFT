// One set of real-time effects for both bridge plots, independent of simulation compression.
import { Palette } from '../game/Palette';
import { Typeface } from '../render/Typeface';
import type { IBridgeCues, IPlotFlash } from '../game/BridgeCues';
import type { ContactLabelLayout } from '../render/ContactLabelLayout';
import { worldToScreen, type Camera } from '../render/camera';
import type { Vec2 } from '../sim/vec';
import { clockText } from './clockText';
import { HIT_EFFECTS } from './hitEffects';

interface Burst extends IPlotFlash {
  /** Delayed until the first available plot. Changing stations cannot restart a running effect. */
  born: number | null;
  received: number;
}

const BURST_MS = 1_600;
const BLAST_MS = 4_000;

/** A clipped flash points out of the plot. The tip stays inside either a circular rim or the NAV toolbar. */
function edge(ctx: CanvasRenderingContext2D, at: Vec2, cam: Camera, radius: number | undefined, top: number,
    color: string, age: number, stamp: string, labels?: ContactLabelLayout): boolean {
  const w = cam.widthPx / 2, h = cam.heightPx / 2;
  const dx = at.x - w, dy = at.y - h;
  const length = Math.hypot(dx, dy);
  if (length === 0) return false;
  const scale = radius !== undefined ? radius / length
    : Math.min(dx ? w / Math.abs(dx) : Infinity, dy ? (dy < 0 ? h - top : h) / Math.abs(dy) : Infinity);
  if (scale >= 1) return false;
  const ux = dx / length, uy = dy / length;
  const reach = Math.max(0, length * scale - 9);
  const x = w + ux * reach, y = h + uy * reach;
  ctx.fillStyle = color;
  ctx.globalAlpha = 1 - age;
  ctx.shadowColor = color;
  ctx.shadowBlur = 9;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - 12 * ux + 6 * uy, y - 12 * uy - 6 * ux);
  ctx.lineTo(x - 12 * ux - 6 * uy, y - 12 * uy + 6 * ux);
  ctx.closePath();
  ctx.fill();
  if (stamp) label(ctx, stamp, x - ux * 55, y - uy * 55, cam, top, labels);
  return true;
}

// Keep a delayed time clear of contact captions. On a crowded plot, back the time even if no slot is free.
function label(ctx: CanvasRenderingContext2D, stamp: string, x: number, y: number, cam: Camera, top: number,
    labels?: ContactLabelLayout): void {
  const width = 7 * stamp.length + 6;
  const box = labels?.PlaceTime({ x, y }, width);
  const left = box?.x ?? Math.max(1, Math.min(cam.widthPx - width - 1, x - width / 2));
  const above = box?.y ?? Math.max(top + 1, Math.min(cam.heightPx - 16, y - 7));
  ctx.shadowBlur = 0;
  ctx.fillStyle = Palette.Ground;
  ctx.fillRect(left, above, width, 15);
  ctx.fillStyle = Palette.White;
  ctx.font = Typeface.Of(11);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(stamp, left + width / 2, above + 7.5);
}

export function createBridgeEffects(app: HTMLElement) {
  const flash = document.createElement('div');
  flash.id = 'fx-flash';
  flash.setAttribute('aria-hidden', 'true');
  app.append(flash);
  const bursts: Burst[] = [];

  return {
    /** Ingest even with both plots closed. Keep every located cue and choose one border alert. */
    ingest(cues: IBridgeCues, now: number): void {
      if (cues.reset) bursts.length = 0;
      for (const mark of cues.flashes) bursts.push({ ...mark, born: mark.reactor ? now : null, received: now });
      const kind = cues.damage ? 'damage' : cues.warning || cues.lost ? 'warning' : cues.defence ? 'defence' : cues.hit ? 'hit' : null;
      if (kind) {
        flash.dataset.kind = kind;
        flash.classList.remove('on');
        void flash.offsetWidth;
        flash.classList.add('on');
      }
    },

    drawBursts(ctx: CanvasRenderingContext2D, cam: Camera, now: number, radius?: number, top = 0, labels?: ContactLabelLayout): void {
      if (!bursts.length) return;
      ctx.save();
      let retained = 0;
      for (const burst of bursts) {
        burst.born ??= now;
        const age = (now - burst.born) / (burst.reactor ? BLAST_MS : BURST_MS);
        if (age > 1) continue;
        bursts[retained++] = burst;
        const at = worldToScreen(cam, burst.pos);
        const color = burst.danger ? Palette.Red : Palette.Bright;
        const stamp = burst.born > burst.received ? clockText(burst.time) : '';
        if (!burst.reactor && edge(ctx, at, cam, radius, top, color, age, stamp, labels)) continue;
        if (stamp) {
          ctx.globalAlpha = 1 - age;
          label(ctx, stamp, at.x, at.y + (at.y + 57 < cam.heightPx ? 45 : -45), cam, top, labels);
        }
        if (burst.reactor) {
          // A reactor: a white core, then an orange shell racing outward.
          ctx.globalAlpha = 1 - age;
          ctx.shadowColor = Palette.Amber;
          ctx.shadowBlur = 24;
          ctx.strokeStyle = Palette.Amber;
          ctx.lineWidth = 3;
          for (const scale of [1, 0.7, 0.4]) {
            ctx.beginPath();
            ctx.arc(at.x, at.y, 10 + 140 * age * scale, 0, 2 * Math.PI);
            ctx.stroke();
          }
          if (age < 0.4) {
            ctx.fillStyle = Palette.White;
            ctx.globalAlpha = 1 - age * 2.5;
            ctx.beginPath();
            ctx.arc(at.x, at.y, 14 * (1 - age), 0, 2 * Math.PI);
            ctx.fill();
          }
          continue;
        }
        const ms = now - burst.born;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.shadowColor = color;
        // Shockwave: two rings racing out and fading.
        if (HIT_EFFECTS.shockwave) {
          ctx.globalAlpha = 1 - age;
          ctx.shadowBlur = 12;
          ctx.lineWidth = 2;
          for (const scale of [1, 0.55]) {
            ctx.beginPath();
            ctx.arc(at.x, at.y, 6 + 34 * age * scale, 0, 2 * Math.PI);
            ctx.stroke();
          }
        }
        // Debris: six to ten sparks on fixed headings (from the burst's place), flying out and fading.
        if (HIT_EFFECTS.debris) {
          ctx.shadowBlur = 4;
          ctx.lineWidth = 1.5;
          ctx.globalAlpha = 1 - age;
          const seed = Math.abs(Math.sin(burst.pos.x * 12.9898 + burst.pos.y * 78.233) * 43758.5453);
          const sparks = 6 + Math.floor((seed % 1) * 5);
          for (let i = 0; i < sparks; i++) {
            const heading = 2 * Math.PI * (i + ((seed * (i + 1)) % 1) * 0.6) / sparks;
            const reach = 8 + 30 * age * (0.7 + ((seed * (i + 7)) % 1) * 0.6);
            const x = at.x + reach * Math.cos(heading);
            const y = at.y + reach * Math.sin(heading);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + 4 * Math.cos(heading), y + 4 * Math.sin(heading));
            ctx.stroke();
          }
        }
        // Flash: a white disc for the first 0.2 s.
        if (HIT_EFFECTS.flash && ms < 200) {
          ctx.shadowBlur = 16;
          ctx.fillStyle = Palette.White;
          ctx.globalAlpha = 1 - ms / 200;
          ctx.beginPath();
          ctx.arc(at.x, at.y, 9, 0, 2 * Math.PI);
          ctx.fill();
          ctx.fillStyle = color;
        }
        // Target blink: the struck place flashes a bracket on and off for a second.
        if (HIT_EFFECTS.blink && ms < 1_000 && Math.floor(ms / 125) % 2 === 0) {
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(at.x - 11, at.y - 11, 22, 22);
        }
      }
      bursts.length = retained;
      ctx.restore();
    },
  };
}
