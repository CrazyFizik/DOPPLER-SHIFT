import { createFlight, type InstalledFlight } from '../sim/flight/installed';
import { SIM_DT } from '../sim/clock';
import type { PilotKind } from '../sim/flight/flightPilot';
import type { HullState } from '../sim/flight/hull';
import { add, length, scale, sub, vec, type Vec2 } from '../sim/vec';
import { comparisonLegComplete, comparisonLegGoal, goalAt, type ComparisonGoal, type ComparisonRoute } from './flightComparison';
import type { IntegrationMethod } from '../sim/physics/integrator';

/** The preview and live plot observe the same waypoint boundary as the comparison workers. */
class PlotFlight {
  readonly flight: InstalledFlight;
  state: HullState;
  ticks = 0;
  leg = 0;
  readonly legGoals: ComparisonGoal[] = [];

  constructor(readonly route: ComparisonRoute, pilot: PilotKind) {
    this.flight = createFlight(route.model, pilot, route.integrationMethod);
    this.state = route.state;
  }

  withIntegrationMethod(method: IntegrationMethod): PlotFlight {
    const next = new PlotFlight({ ...this.route, integrationMethod: method }, this.flight.pilot.kind);
    next.state = this.state;
    next.ticks = this.ticks;
    next.leg = this.leg;
    // Keep historical handoffs; the active leg is planned from its measured state.
    next.legGoals.push(...this.legGoals.slice(0, this.leg));
    return next;
  }

  get finished(): boolean {
    return this.leg === this.route.goals.length;
  }

  step(coastAfterArrival: boolean): void {
    const previous = this.state;
    const elapsed = this.ticks * SIM_DT;
    let goal = null;
    while (!this.finished) {
      const firstTick = !this.legGoals[this.leg];
      const planned = this.legGoals[this.leg] ??= comparisonLegGoal(this.route, this.leg, this.flight, previous);
      const waypoint = goalAt(planned, elapsed);
      if (!comparisonLegComplete(this.route, this.flight, previous, waypoint, firstTick)) {
        goal = waypoint;
        break;
      }
      this.leg++;
    }
    if (this.finished && !coastAfterArrival) {
      return;
    }
    this.state = this.flight.step(previous, goal, SIM_DT).state;
    this.ticks++;
  }
}

/** Sample the curves every quarter second of simulated time. */
const SAMPLE_TICKS = Math.round(0.25 / SIM_DT);
const FORECAST_TICKS = Math.round(10_000 / SIM_DT);
const TRAIL_CAPACITY = Math.ceil(FORECAST_TICKS / SAMPLE_TICKS);

export class FlightPlot {
  private readonly ctx: CanvasRenderingContext2D;
  live: PlotFlight;
  private preview: PlotFlight;
  private trail: Vec2[];
  private oldestSample = 0;
  private forecast: Vec2[];
  private kmPerPx = 1;

  constructor(private readonly canvas: HTMLCanvasElement, route: ComparisonRoute, pilot: PilotKind) {
    this.ctx = canvas.getContext('2d')!;
    this.live = new PlotFlight(route, pilot);
    this.preview = new PlotFlight(route, pilot);
    this.trail = [route.state.pos];
    this.forecast = [route.state.pos];
  }

  /** Preserve live motion and trail; the forecast starts again at that same state. */
  setIntegrationMethod(method: IntegrationMethod): void {
    if (this.live.flight.integrationMethod === method) {
      return;
    }
    this.live = this.live.withIntegrationMethod(method);
    this.preview = this.live.withIntegrationMethod(method);
    this.forecast = [this.live.state.pos];
  }

  /** Both runs start from the same captured state and resolve a leg's speed at its entry. */
  get resolvedGoals(): readonly ComparisonGoal[] {
    return this.preview.legGoals.length > this.live.legGoals.length ? this.preview.legGoals : this.live.legGoals;
  }

  resize(): void {
    this.canvas.width = Math.max(1, this.canvas.clientWidth);
    this.canvas.height = Math.max(1, this.canvas.clientHeight);
    this.kmPerPx = 400 / Math.min(this.canvas.width, this.canvas.height);
  }

  pointAt(x: number, y: number): Vec2 {
    const center = this.live.route.state.pos;
    return vec(center.x + (x - this.canvas.width / 2) * this.kmPerPx,
      center.y - (y - this.canvas.height / 2) * this.kmPerPx);
  }

  private screen(p: Vec2): Vec2 {
    const center = this.live.route.state.pos;
    return vec(this.canvas.width / 2 + (p.x - center.x) / this.kmPerPx,
      this.canvas.height / 2 - (p.y - center.y) / this.kmPerPx);
  }

  step(): void {
    const previous = this.live.state;
    const finished = this.live.finished;
    this.live.step(true);
    if (!finished && this.live.finished) {
      this.record(previous.pos);
    }
    if (this.live.ticks % SAMPLE_TICKS === 0 && !this.live.finished) {
      this.record(this.live.state.pos);
    }
  }

  private record(pos: Vec2): void {
    if (this.trail.length < TRAIL_CAPACITY) {
      this.trail.push(pos);
    } else {
      this.trail[this.oldestSample] = pos;
      this.oldestSample = (this.oldestSample + 1) % TRAIL_CAPACITY;
    }
  }

  private line(points: Vec2[], color: string, first = 0): void {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = this.screen(points[(first + i) % points.length]);
      if (i === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }

  draw(): string {
    // Build the preview over successive frames so the controls stay available on long experiments.
    const deadline = performance.now() + 4;
    while (!this.preview.finished
        && (!this.preview.flight.pilot.schedulesArrival || this.preview.flight.pilot.ticksLeft !== Infinity)
        && this.preview.ticks < FORECAST_TICKS && performance.now() < deadline) {
      this.preview.step(false);
      if (this.preview.ticks % SAMPLE_TICKS === 0 || this.preview.finished) {
        this.forecast.push(this.preview.state.pos);
      }
    }

    const ctx = this.ctx;
    ctx.fillStyle = '#080c0a';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.strokeStyle = '#22362a';
    const origin = this.screen(this.live.route.state.pos);
    const extent = Math.hypot(origin.x, origin.y) * this.kmPerPx;
    for (let r = 50; r <= extent; r += 50) {
      ctx.beginPath();
      ctx.arc(origin.x, origin.y, r / this.kmPerPx, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.setLineDash([4, 4]);
    this.line(this.forecast, '#6fd3ff');
    ctx.setLineDash([]);
    this.line(this.trail, '#9fd08a', this.oldestSample);
    const elapsed = this.live.ticks * SIM_DT;
    const goals = this.live.route.goals;
    const reactivePlot = this.live.route.keepCourse !== undefined && this.live.flight.pilot.kind === 'reactive';
    for (let i = 0; i < goals.length; i++) {
      const resolved = this.resolvedGoals[i];
      const goal = goalAt(resolved ?? goals[i], elapsed);
      const p = this.screen(goal.pos);
      ctx.strokeStyle = '#657a6b';
      if (i === this.live.leg) {
        ctx.strokeStyle = '#e8f4ff';
      }
      ctx.strokeRect(p.x - 5, p.y - 5, 10, 10);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillText(String(i + 1), p.x + 9, p.y + 3);
      // Intermediate reactive anchors carry a speed hint, not an exit-vector command.
      if ((!reactivePlot || (resolved && !goal.via)) && length(goal.arrive) > 0) {
        this.line([goal.pos, add(goal.pos, scale(goal.arrive, 30))], ctx.strokeStyle);
      }
    }

    const state = this.live.state;
    const p = this.screen(state.pos);
    this.line([state.pos, add(state.pos, scale(state.vel, 30))], '#ffb347');
    ctx.fillStyle = '#ceff79';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI);
    ctx.fill();
    let status = 'ARRIVED';
    if (!this.live.finished) {
      const goal = goalAt(goals[this.live.leg], elapsed);
      const miss = length(sub(goal.pos, state.pos));
      status = 'WP ' + (this.live.leg + 1) + '/' + goals.length + ' · Range ' + miss.toFixed(2) + ' km';
      const ticks = this.live.flight.pilot.ticksLeft;
      if (Number.isFinite(ticks)) {
        status += ' · Leg ETA ' + (ticks * SIM_DT).toFixed(2) + ' s';
      } else if (!this.live.flight.pilot.schedulesArrival) {
        // Use the already completed preview, never start another replay for the readout.
        if (this.preview.finished) {
          status += ' · Route ETA ' + (Math.max(0, this.preview.ticks - this.live.ticks) * SIM_DT).toFixed(2) + ' s';
        } else {
          status += ' · Route ETA —';
        }
      } else {
        status += ' · NO PLAN';
      }
    }
    return 'T+ ' + elapsed.toFixed(1) + ' s · Speed ' + (length(state.vel) * 1000).toFixed(1) + ' m/s · ' + status;
  }
}
