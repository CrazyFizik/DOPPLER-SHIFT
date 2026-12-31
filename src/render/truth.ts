import { Typeface } from './Typeface';
import { Palette } from '../game/Palette';
import { ContactQueries } from '../sim/sensors/picture/ContactQueries';
// Developer view (TRUTH [Y], dev builds or `?dev` only): the simulation's ground truth over the
// NAV plot, to compare with what the ship's sensors make of it. Every ship (a wreck marked as
// such), torpedo and space object at its true place with its id, and a line from each of our
// tracks to the object behind its last ranged plot (the tracker's truth tag). Nothing here is
// sensor data: the player's game never shows it.
import type { Encounter } from '../sim/ship/encounter';
import type { SpaceShip } from '../sim/ship/spaceShip';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { strokeVisibleSegmentPx } from './trackExtension';
import { eTrackStatus } from '../sim/sensors/enums';

/** White with a cyan cast: apart from every contact, task and bearing colour. */

interface TruthMark {
  pos: Vec2;
  label: string;
  shape: 'ship' | 'wreck' | 'torpedo' | 'object';
}

function marks(encounter: Encounter, observer: SpaceShip): Map<number, TruthMark> {
  const all = new Map<number, TruthMark>();
  for (const ship of encounter.ships) {
    if (ship === observer) continue;
    const wreck = ship.Destroyed;
    all.set(ship.id, {
      pos: ship.helm.s.pos, shape: wreck ? 'wreck' : 'ship',
      label: `#${ship.id} ${wreck ? "WRECK " : ""}${ship.identity.pennant} ${ship.identity.name} ${ship.identity.side}`,
    });
  }
  for (const torpedo of encounter.torpedoes) {
    const mine = torpedo.ownerId === observer.id;
    all.set(torpedo.id, { pos: torpedo.pos, shape: 'torpedo', label: `#${torpedo.id} ${mine ? 'OWN ' : ''}${torpedo.type}` });
  }
  for (const object of encounter.environment.objects) {
    all.set(object.id, { pos: object.pos, shape: 'object', label: `#${object.id} ${object.kind}` });
  }
  return all;
}

function drawShape(ctx: CanvasRenderingContext2D, p: Vec2, shape: TruthMark['shape']): void {
  const s = shape === 'ship' || shape === 'wreck' ? 6 : 3;
  ctx.beginPath();
  if (shape === 'torpedo' || shape === 'object') {
    ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
  } else {
    // A ship is a plus; a wreck a plus in a circle.
    ctx.moveTo(p.x - s, p.y);
    ctx.lineTo(p.x + s, p.y);
    ctx.moveTo(p.x, p.y - s);
    ctx.lineTo(p.x, p.y + s);
    if (shape === 'wreck') ctx.arc(p.x, p.y, s + 2, 0, Math.PI * 2);
  }
  ctx.stroke();
}

export function drawTruth(ctx: CanvasRenderingContext2D, cam: Camera, encounter: Encounter, observer: SpaceShip, time: number): void {
  const truth = marks(encounter, observer);
  ctx.save();
  ctx.strokeStyle = Palette.White;
  ctx.fillStyle = Palette.White;
  ctx.font = Typeface.Of(10);
  ctx.lineWidth = 1;
  // Each track to the object it follows: a dotted tie, labelled with the track number.
  ctx.globalAlpha = 0.55;
  ctx.setLineDash([2, 3]);
  for (const track of observer.sensors.contacts.Records) {
    if (track.status === eTrackStatus.Lost || track.pos === null) continue;
    const object = truth.get(track.key);
    const at = ContactQueries.Position(track, time);
    if (!object || !at) continue;
    const from = worldToScreen(cam, at);
    const to = worldToScreen(cam, object.pos);
    strokeVisibleSegmentPx(ctx, cam, from, to);
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.9;
  for (const mark of truth.values()) {
    const p = worldToScreen(cam, mark.pos);
    if (p.x < -50 || p.y < -50 || p.x > cam.widthPx + 50 || p.y > cam.heightPx + 50) continue;
    drawShape(ctx, p, mark.shape);
    ctx.fillText(mark.label, p.x + 8, p.y + 12);
  }
  // Which tracks claim each object: several numbers on one object are duplicates.
  const claims = new Map<number, number[]>();
  for (const track of observer.sensors.contacts.Records) {
    if (track.status === eTrackStatus.Lost || track.status === eTrackStatus.Tentative || track.pos === null || !truth.has(track.key)) continue;
    claims.set(track.key, [...(claims.get(track.key) ?? []), track.number]);
  }
  for (const [key, numbers] of claims) {
    const p = worldToScreen(cam, truth.get(key)!.pos);
    ctx.fillText(numbers.map((n) => 'T' + String(n).padStart(2, '0')).join(' '), p.x + 8, p.y + 24);
  }
  ctx.restore();
}
