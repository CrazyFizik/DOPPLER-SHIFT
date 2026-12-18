// The captain's PURSUE order: close on one of our own tracks until a torpedo we carry would more
// likely find the target than miss it, then hold that range and match the track's velocity.
//
// Everything comes from our own picture, never from truth: the goal is the track's estimate, and
// the shot's chance is the one the weapons officer weighs (weaponChoice.ts, the seeker's footprint
// against the track's error). A seduced or drifting track leads the pursuit astray as it would
// lead a torpedo. The hold range only shrinks: when the track degrades (a jammer, a lost radar)
// the ship closes again until the shot is good.
import { TICKS_PER_SECOND } from '../clock';
import { VernierFlight } from '../flight/installed';
import { eTrackStatus } from '../sensors/enums';
import type { Order, SpaceShip } from '../ship/spaceShip';
import { shipView, type TrackView } from '../ship/view';
import { TORPEDO_TYPES, type TorpedoType } from '../weapons/torpedoBlueprints';
import { TorpedoCatalogue } from '../weapons/TorpedoCatalogue';
import { Cruise, CRUISE_TUNING } from './cruise';
import { HUNTER_TUNING } from './hunter';
import { seekerChance } from './weaponChoice';

const Tuning = {
    /**
     * The hold point: a shot at even odds. There the weapons officer's own weighing (weaponChoice.ts,
     * hunter.ts) values firing now (chance × warhead) as much as waiting for a perfect solution
     * ((1 − chance) × warhead).
     */
    ShotChance: 0.5,
} as const;

/** A standing PURSUE order on one track. The player's helm renews it every decision. */
export class Pursuit
{
    private readonly _cruise = new Cruise();
    private _next = -Infinity;
    private _hold: number | null = null;
    private _ended = false;

    public constructor(private readonly _track: number) { }

    /** The pursued track's display number. */
    public get Track(): number
    {
        return this._track;
    }

    /** The track is gone from our picture: the order is over. */
    public get Ended(): boolean
    {
        return this._ended;
    }

    /** True once a shot is good: the ship holds the range instead of closing. */
    public get Holding(): boolean
    {
        return this._hold !== null;
    }

    /** This tick's helm orders: a fresh station sample once per decision, nothing in between. */
    public Orders(ship: SpaceShip): Order[]
    {
        const tick = ship.helm.timeTicks;
        if (this._ended || tick < this._next) return [];
        this._next = tick + HUNTER_TUNING.decide_s * TICKS_PER_SECOND;
        const view = shipView(ship, null, tick / TICKS_PER_SECOND, undefined, ship.weapons.rounds);
        return this.Steer(ship, view.tracks.find((t) => t.number === this._track));
    }

    /** One decision on what our picture shows of the pursued track now (undefined: no longer held). */
    public Steer(ship: SpaceShip, track: TrackView | undefined): Order[]
    {
        const interval = HUNTER_TUNING.decide_s;
        if (!track || track.status === eTrackStatus.Lost)
        {
            this._ended = true;
            return [{ kind: 'coast' }];
        }
        // A bearing-only track has no point to hold: the last sample runs out and the ship coasts.
        if (!track.pos) return [];
        const own = ship.helm.s;
        const dx = own.pos.x - track.pos.x;
        const dy = own.pos.y - track.pos.y;
        const range = Math.hypot(dx, dy);
        if (Pursuit.ShotChance(ship, track, range) >= Tuning.ShotChance) this._hold = Math.min(this._hold ?? range, range);
        else this._hold = null;
        const standoff = Math.max(this._hold ?? 0, Pursuit.Floor(ship));
        const k = range > 0 ? standoff / range : 0;
        const point = { x: track.pos.x + dx * k, y: track.pos.y + dy * k };
        if (ship.helm.flight instanceof VernierFlight)
        {
            return [{ kind: 'station', leader: -this._track, point, velocity: { ...track.vel }, speed: CRUISE_TUNING.approach_kms, interval }];
        }
        // The research models without a vernier drive fly to the hold point and stop there.
        return this._cruise.to(ship, point, CRUISE_TUNING.approach_kms);
    }

    /**
     * The best chance among the torpedoes aboard that a round fired now finds the target. A round
     * also has to get there: at its cruise speed less the target's opening rate, within its life.
     */
    private static ShotChance(ship: SpaceShip, track: TrackView, range: number): number
    {
        const own = ship.helm.s;
        const opening = range > 0
            ? ((track.vel.x - own.vel.x) * (track.pos!.x - own.pos.x) + (track.vel.y - own.vel.y) * (track.pos!.y - own.pos.y)) / range : 0;
        let best = 0;
        for (const type of TORPEDO_TYPES)
        {
            if (Pursuit.Aboard(ship, type) === 0) continue;
            const spec = TorpedoCatalogue.Get(type, ship.blueprint.tubeSize);
            const closing = spec.motor.cruise_kms - opening;
            if (closing <= 0 || range / closing > spec.life_s) continue;
            best = Math.max(best, seekerChance(type, track, ship));
        }
        return best;
    }

    private static Aboard(ship: SpaceShip, type: TorpedoType): number
    {
        const weapons = ship.weapons;
        return weapons.stores[type] + weapons.tubes.filter((tube) => tube.loaded === type).length;
    }

    /** Never hold inside the fragment radius of a warhead we carry: it would be lethal to us too. */
    private static Floor(ship: SpaceShip): number
    {
        let floor = 0;
        for (const type of TORPEDO_TYPES)
        {
            floor = Math.max(floor, TorpedoCatalogue.Get(type, ship.blueprint.tubeSize).warhead.fragmentRadius_km);
        }
        return floor;
    }
}
