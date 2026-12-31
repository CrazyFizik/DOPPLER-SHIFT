// How AI ships travel: burn, coast, burn. A plume is seen across the sector, so
// a ship that keeps its drive lit is never lost; one that boosts to a cruise speed, shuts down and
// coasts disappears from infrared until it brakes. The autopilot's goTo burns all the way (to the
// midpoint, then braking), so the captain cuts it to COAST once the ship moves toward its point
// at cruise speed, and orders goTo again when the braking distance comes up.
import type { Order, SpaceShip } from '../ship/spaceShip';
import type { Vec2 } from '../vec';

export const CRUISE_TUNING = {
  /**
   * Cruise speeds by purpose, km/s: a zone patrol crosses its 3,000 km zone in about two hours,
   * a hunter closes faster.
   */
  patrol_kms: 0.4,
  approach_kms: 0.8,
  evade_kms: 1,
  trade_kms: 0.8,
  /** The braking distance is taken this much longer, plus `turn_s` of travel to flip the ship. */
  brakeMargin: 1.3,
  turn_s: 90,
  /** Coasting more than this off the line to the point (or slower than half the cruise speed toward it) burns again, degrees. */
  driftLimit_deg: 15,
  /** A new point farther than this from the current one (or this share of the distance) restarts the leg, km. */
  retarget_km: 300,
  retargetShare: 0.1,
};

export class Cruise {
  target: Vec2 | null = null;
  phase: 'boost' | 'coast' | 'brake' = 'boost';

  Clone(): Cruise {
    const copy = new Cruise();
    copy.target = this.target && { ...this.target };
    copy.phase = this.phase;
    return copy;
  }

  /** Forget the leg (the next `to` starts a new one). */
  reset(): void {
    this.target = null;
  }

  /** This decision's orders toward `target` at `speed`. */
  to(ship: SpaceShip, target: Vec2, speed: number): Order[] {
    const c = CRUISE_TUNING;
    const s = ship.helm.s;
    const dx = target.x - s.pos.x;
    const dy = target.y - s.pos.y;
    const distance = Math.hypot(dx, dy);
    const goTo: Order = { kind: 'goTo', point: { ...target } };
    const moved = this.target ? Math.hypot(target.x - this.target.x, target.y - this.target.y) : Infinity;
    if (moved > Math.max(c.retarget_km, c.retargetShare * distance)) {
      this.target = { ...target };
      this.phase = 'boost';
      return [goTo];
    }
    const flying = ship.helm.orderKind === 'goTo' && !!ship.helm.route && ship.helm.route.points.length > 0
      && Math.hypot(ship.helm.route.points[ship.helm.route.points.length - 1].x - target.x,
        ship.helm.route.points[ship.helm.route.points.length - 1].y - target.y) < 1;
    const speedNow = Math.hypot(s.vel.x, s.vel.y);
    const toward = distance > 0 ? (s.vel.x * dx + s.vel.y * dy) / distance : 0;
    const accel = Math.max(1e-6, ship.helm.flight.view(s).accel);
    const braking = c.brakeMargin * speedNow * speedNow / (2 * accel) + speedNow * c.turn_s;
    const offLine = speedNow > 0 && distance > 0 ? Math.acos(Math.max(-1, Math.min(1, toward / speedNow))) * 180 / Math.PI : 0;
    if (this.phase !== 'brake' && distance <= braking) this.phase = 'brake';
    if (this.phase === 'boost' && toward >= speed && offLine <= c.driftLimit_deg / 2) this.phase = 'coast';
    if (this.phase === 'coast' && (offLine > c.driftLimit_deg || toward < speed / 2)) this.phase = 'boost';
    if (this.phase === 'coast') return ship.helm.orderKind === 'coast' ? [] : [{ kind: 'coast' }];
    return flying ? [] : [goTo];
  }
}
