import type { Vec2 } from '../../vec';
import { endpointRouteVelocity, deadbeat, FlightPilot, ZERO, type Goal, type LegEstimate, type VectorView } from '../flightPilot';
import type { VernierCommand } from './dynamics';
import { ArrivalTime, vernierControlFrame, type VernierView } from './pilot';
import { bangProfile, trackBurn, type BurnReference } from './twoBurns';
import { ePilotKind } from '../enums';
import { sameMotion, sampleHull, type HullSample, type HullState } from '../hull';

/** Fly two constant-direction reference burns with RCS thrust available during
 * each slew, falling back to a fixed-axis vector profile when required. A discrete
 * ZEM/ZEV correction feeds the measured endpoint error back into the reference.
 * This is bang-bang-inspired reference tracking, not a pure full-thrust switching
 * surface. The current ratings price the deadline; the real allocator and common
 * tank determine delivery, and the clock replans after a missed arrival. */
export class VernierBangBangPilot extends FlightPilot<VernierView, VernierCommand> {
  readonly kind = ePilotKind.BangBang;
  readonly schedulesArrival = true;
  routeVelocity(incoming: Vec2, outgoing: Vec2 | undefined, accel: number): Vec2 {
    return endpointRouteVelocity(incoming, outgoing, accel);
  }
  private reference: BurnReference | null = null;
  private _exit: HullSample | null = null;
  constructor(private readonly clock = new ArrivalTime()) {
    super();
  }
  get goal() {
    return this.clock.goal;
  }
  get arrived() {
    return this.clock.arrived;
  }
  get ticksLeft() {
    return this.clock.ticks;
  }
  override hasArrived(view: VectorView, goal: Goal, dt: number): boolean {
    return this.clock.hasArrived(view, goal, dt);
  }

  /** The clock handles changes to drive authority. Detect a separate
   * interruption of the motion delivered by the previous physical step. */
  public RecordExit(state: HullState, dt: number): void
  {
      this._exit = sampleHull(state, dt);
  }

  steer(view: VernierView, goal: Goal, dt: number): VernierCommand {
    const last = this._exit;
    this._exit = null;
    if (last && !sameMotion(last, view, dt))
    {
        this.clock.Invalidate();
        this.reference = null;
    }
    this.clock.update(view, goal, dt, this.kind);
    const n = this.clock.ticks;
    if (this.clock.coasting || n <= 0 || !Number.isFinite(n)) {
      return { accel: ZERO };
    }
    const frame = vernierControlFrame(view, goal, dt);
    let first: Vec2;
    if (n === 1 || n === 2) {
      first = deadbeat(frame, n, dt);
    }
    else {
      if (this.clock.elapsed === 1 || this.reference === null || n !== this.reference.ticks - this.reference.elapsed) {
        this.reference = { plan: bangProfile(view, frame, n, dt), frame, ticks: n, elapsed: 0 };
      }
      const tracked = trackBurn(this.reference, frame, dt);
      first = tracked.accel;
      this.reference = tracked.next;
    }
    this.clock.ticks--;
    return { accel: first };
  }

  estimate(view: VernierView, goal: Goal, dt: number): LegEstimate {
    return this.clock.estimate(view, goal, dt, this.kind);
  }
  clone(): VernierBangBangPilot {
    const copy = new VernierBangBangPilot(this.clock.clone());
    // Profiles and their past reference states are immutable.
    copy.reference = this.reference;
    copy._exit = this._exit;
    return copy;
  }
}
