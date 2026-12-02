import type { Vec2 } from './vec';

export interface TrackPoint {
  tick: number;
  pos: Vec2;
}

/** The state at the last published position, including any waypoints passed in the preview. */
export interface TrackForecast<S> {
  points: TrackPoint[];
  end: Readonly<S>;
  stopped: boolean;
}

interface FlightModel<S> {
  clone(ship: S): S;
  position(ship: S): Vec2;
  step(ship: S): void;
  stopped(ship: S): boolean;
}

/** Fly one private copy ahead. Keep quarter-second plot samples and the exact end tick. */
export class RollingTrack<S extends { tick: number }> {
  private source?: S;
  private tail?: S;
  private revision: unknown;
  private horizon = 0;
  private lastTick = -1;
  private readonly samples: TrackPoint[] = [];

  constructor(private readonly model: FlightModel<S>, private readonly sampleEvery: number | ((ship: S) => number) = 15) {}

  update(live: S, revision: unknown, horizonTicks: number, maxSteps = Infinity): TrackPoint[] {
    return this.updateWithEnd(live, revision, horizonTicks, maxSteps).points;
  }

  updateWithEnd(live: S, revision: unknown, horizonTicks: number, maxSteps = Infinity): TrackForecast<S> {
    const now = live.tick;
    if (!this.tail || this.source !== live || this.revision !== revision || this.horizon !== horizonTicks ||
        now < this.lastTick || (now > this.tail.tick && !this.model.stopped(this.tail))) {
      this.tail = this.model.clone(live);
      this.source = live;
      this.revision = revision;
      this.horizon = horizonTicks;
      this.samples.length = 0;
    }
    this.lastTick = now;
    const tail = this.tail;
    const endTick = now + horizonTicks;
    const here = { tick: now, pos: this.model.position(live) };

    let past = 0;
    while (past < this.samples.length && this.samples[past].tick <= now) past++;
    if (past) this.samples.splice(0, past);

    const samplesEvery = typeof this.sampleEvery === 'number' ? this.sampleEvery : this.sampleEvery(live);
    for (let i = 0; i < maxSteps && tail.tick < endTick && !this.model.stopped(tail); i++) {
      this.model.step(tail);
      if (tail.tick % samplesEvery === 0) {
        this.samples.push({ tick: tail.tick, pos: this.model.position(tail) });
      }
    }

    // A new order is calculated across frames. Never show a partial horizon as the flight plan.
    const stopped = this.model.stopped(tail);
    if (tail.tick <= now || (tail.tick < endTick && !stopped)) {
      return { points: [here], end: live, stopped: this.model.stopped(live) };
    }
    const path = [here, ...this.samples];
    if (path[path.length - 1].tick !== tail.tick) path.push({ tick: tail.tick, pos: this.model.position(tail) });
    return { points: path, end: tail, stopped };
  }
}
