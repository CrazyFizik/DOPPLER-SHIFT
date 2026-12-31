// The captain chooses a radius around a local track. NAV and the helm use the same near-side point.
import { TICKS_PER_SECOND } from '../clock';
import { VernierFlight } from '../flight/installed';
import { eTrackMode, eTrackStatus } from '../sensors/enums';
import type { Order, SpaceShip } from '../ship/spaceShip';
import type { TrackView } from '../ship/view';
import { TORPEDO_TYPES, TorpedoCatalogue } from '../weapons/catalog/TorpedoCatalogue';
import type { Vec2 } from '../vec';
import { Cruise, CRUISE_TUNING } from './cruise';
import { HUNTER_TUNING } from './hunter';

const Tuning = {
    QuickRange_km: 1_000,
    HoldFraction: 0.01,
    MinTolerance_km: 0.4,
    MaxTolerance_km: 10,
    Trim_kms: 0.01,
    Settled_kms: 0.0001,
} as const;

/** A standing PURSUE order on one track. The player's helm renews it every decision. */
export class Pursuit
{
    private _cruise = new Cruise();
    private _next = -Infinity;
    private _holding = false;
    private _lastVelocity: Vec2 | null = null;
    private _lastMean: Vec2 | null = null;
    private _ended = false;

    public constructor(public readonly Track: number, public readonly Range_km: number,
        public readonly Reference?: number)
    {
        if (!Number.isSafeInteger(Range_km) || Range_km < 1) throw new RangeError('Invalid pursuit range');
    }

    /** A datum marks a search area. Its last velocity no longer moves the symbol. */
    public static HasFix(track: TrackView | undefined): track is TrackView & { pos: Vec2 }
    {
        return !!track?.pos && track.status !== eTrackStatus.Lost && track.mode !== eTrackMode.Datum;
    }

    /** Join a close contact at its present range. Repeating a click preserves a captain's explicit order. */
    public static Quick(ship: SpaceShip, track: TrackView | undefined, current?: Pursuit | null): Pursuit | null
    {
        if (!Pursuit.HasFix(track)) return null;
        if (current && !current.Ended && current.Matches(track)) return current;
        const pos = ship.helm.s.pos;
        const separation = Math.hypot(pos.x - track.pos.x, pos.y - track.pos.y);
        const range = Math.min(Math.round(separation), Tuning.QuickRange_km);
        return new Pursuit(track.number, Math.max(range, Pursuit.MinimumRange(ship)), track.reference);
    }

    /** Keep the selected contact even when another symbol reuses its number. */
    public Matches(track: TrackView): boolean
    {
        return track.number === this.Track && (this.Reference === undefined || track.reference === this.Reference);
    }

    /** The track is gone from our picture: the order is over. */
    public get Ended(): boolean
    {
        return this._ended;
    }

    /** Within the ordered band and drifting with the target. */
    public get Holding(): boolean
    {
        return this._holding;
    }

    /** This tick's helm orders: a fresh station sample once per decision, nothing in between. */
    public Orders(ship: SpaceShip): Order[]
    {
        const tick = ship.helm.timeTicks;
        if (this._ended || tick < this._next) return [];
        this._next = tick + HUNTER_TUNING.decide_s * TICKS_PER_SECOND;
        const picture = ship.PublishPicture(tick / TICKS_PER_SECOND);
        return this.Steer(ship, picture.Tracks.find(t => this.Matches(t)));
    }

    /** One decision on what our picture shows of the pursued track now (undefined: no longer held). */
    public Steer(ship: SpaceShip, track: TrackView | undefined): Order[]
    {
        const interval = HUNTER_TUNING.decide_s;
        if (this._ended) return [];
        if (!track || !this.Matches(track) || track.status === eTrackStatus.Lost)
        {
            this._ended = true;
            this._holding = false;
            return [{ kind: 'coast' }];
        }
        if (!Pursuit.HasFix(track))
        {
            this._holding = false;
            this._lastVelocity = null;
            this._lastMean = null;
            return this.Coast(ship);
        }
        const { pos, vel } = ship.helm.s;
        const range = this.Distance(ship);
        const point = Pursuit.Point(pos, track.pos, range);
        const tolerance = Math.min(Tuning.MaxTolerance_km, Math.max(Tuning.MinTolerance_km, range * Tuning.HoldFraction));
        const onRange = Math.hypot(pos.x - point.x, pos.y - point.y) <= tolerance;
        // Average adjacent velocity estimates. Differencing noisy observations as if they
        // were a formation leader's telemetry can demand a full burn on every update.
        // Start on the ring assuming zero slip until the first pair of observations.
        const previous = this._lastVelocity ?? (onRange ? vel : track.vel);
        const velocity = { x: (track.vel.x + previous.x) / 2, y: (track.vel.y + previous.y) / 2 };
        // Finish matching a steady velocity. Never demand precision finer than the
        // change in the filtered measurement, up to the normal coasting threshold.
        const change = this._lastMean ? Math.hypot(velocity.x - this._lastMean.x, velocity.y - this._lastMean.y) : Infinity;
        const settling = !this._holding && ship.helm.flight instanceof VernierFlight;
        const trim = settling ? Math.min(Tuning.Trim_kms, Math.max(Tuning.Settled_kms, change)) : Tuning.Trim_kms;
        this._lastVelocity = { ...track.vel };
        this._lastMean = velocity;
        this._holding = onRange && Math.hypot(vel.x - velocity.x, vel.y - velocity.y) <= trim;
        if (this._holding) return this.Coast(ship);
        if (ship.helm.flight instanceof VernierFlight)
        {
            return [{ kind: 'station', leader: -this.Track, point, velocity, speed: CRUISE_TUNING.approach_kms,
                interval, followAcceleration: false }];
        }
        // The research models without a vernier drive fly to the hold point and stop there.
        return this._cruise.to(ship, point, CRUISE_TUNING.approach_kms);
    }

    private Coast(ship: SpaceShip): Order[]
    {
        this._cruise.reset();
        return ship.helm.orderKind === 'coast' ? [] : [{ kind: 'coast' }];
    }

    public static Point(own: Vec2, target: Vec2, range_km: number): Vec2
    {
        const dx = own.x - target.x;
        const dy = own.y - target.y;
        const separation = Math.hypot(dx, dy);
        if (separation === 0) return { x: target.x + range_km, y: target.y };
        const k = range_km / separation;
        return { x: target.x + dx * k, y: target.y + dy * k };
    }

    /** A refit may add a larger warhead while the order is active. */
    public Distance(ship: SpaceShip): number
    {
        return Math.max(this.Range_km, Pursuit.MinimumRange(ship));
    }

    public static MinimumRange(ship: SpaceShip): number
    {
        let floor = 1;
        for (const type of TORPEDO_TYPES)
        {
            if (ship.Bay.Aboard(type) <= 0) continue;
            floor = Math.max(floor, TorpedoCatalogue.Get(type, ship.blueprint.tubeSize).warhead.fragmentRadius_km);
        }
        return Math.ceil(floor);
    }

    public Clone(): Pursuit
    {
        const copy = new Pursuit(this.Track, this.Range_km, this.Reference);
        copy._cruise = this._cruise.Clone();
        copy._next = this._next;
        copy._holding = this._holding;
        copy._lastVelocity = structuredClone(this._lastVelocity);
        copy._lastMean = structuredClone(this._lastMean);
        copy._ended = this._ended;
        return copy;
    }
}
