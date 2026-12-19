import { pdsAmmo, stockPds, type SpaceShip } from '../sim/ship/spaceShip';
import type { Vec2 } from '../sim/vec';
import { TORPEDO_TYPES, type TorpedoType } from '../sim/weapons/torpedoBlueprints';
import type { SectorRun, SECTOR_TUNING } from './sector';

/** Common berth limits and stores accounting for ports and service craft. */
export class Dock
{
    public constructor(private readonly _radius_km: number, private readonly _speed_kms: number,
        private readonly _inclusive = true) {}

    public Alongside(ship: SpaceShip, position: Vec2, velocity?: Vec2): boolean
    {
        const { pos, vel } = ship.helm.s;
        const range = Math.hypot(pos.x - position.x, pos.y - position.y);
        const speed = Math.hypot(vel.x - (velocity?.x ?? 0), vel.y - (velocity?.y ?? 0));
        return this._inclusive ? range <= this._radius_km && speed <= this._speed_kms
            : range < this._radius_km && speed < this._speed_kms;
    }

    private static MissingRounds(ship: SpaceShip, type: TorpedoType): number
    {
        const { stores, tubes } = ship.weapons;
        const loaded = tubes.filter(tube => tube.loaded === type).length;
        return Math.max(0, (ship.blueprint.loadout[type] ?? 0) - stores[type] - loaded);
    }

    private static PdsCapacity(ship: SpaceShip): number
    {
        const { mounts, magazine_s, reserve_s } = ship.blueprint.pds;
        return mounts * magazine_s + reserve_s;
    }

    public static NeedsStores(ship: SpaceShip, fuelThreshold: number): boolean
    {
        return ship.helm.s.propellant < ship.units.flight.tank.spec.capacity_t * fuelThreshold
            || ship.ew.chaff < ship.blueprint.ew.decoyKits
            || pdsAmmo(ship) < Dock.PdsCapacity(ship)
            || TORPEDO_TYPES.some(type => Dock.MissingRounds(ship, type) > 0);
    }

    /** Credit loaded tubes and mounted ammunition against the ship's loadout. */
    public static Restock(ship: SpaceShip): void
    {
        for (const type of TORPEDO_TYPES) ship.weapons.stores[type] += Dock.MissingRounds(ship, type);
        ship.ew.chaff = Math.max(ship.ew.chaff, ship.blueprint.ew.decoyKits);
        stockPds(ship, Dock.PdsCapacity(ship));
        ship.helm.s.propellant = Math.max(ship.helm.s.propellant, ship.units.flight.tank.spec.capacity_t);
    }

    /** One second of gradual replenishment. Replace the most depleted torpedo family first. */
    public static SupplySecond(ship: SpaceShip, clocks: Pick<SectorRun, 'torpedoClock_s' | 'chaffClock_s'>,
        rates: typeof SECTOR_TUNING.resupply): void
    {
        let next: TorpedoType | undefined;
        let largest = 0;
        for (const type of TORPEDO_TYPES)
        {
            const missing = Dock.MissingRounds(ship, type);
            if (missing <= largest) continue;
            next = type;
            largest = missing;
        }
        if (next && ++clocks.torpedoClock_s >= rates.torpedo_s)
        {
            clocks.torpedoClock_s = 0;
            ship.weapons.stores[next]++;
        }
        if (ship.ew.chaff < ship.blueprint.ew.decoyKits && ++clocks.chaffClock_s >= rates.chaff_s)
        {
            clocks.chaffClock_s = 0;
            ship.ew.chaff++;
        }
        stockPds(ship, Math.min(Dock.PdsCapacity(ship), pdsAmmo(ship) + rates.pdcPerSecond));
        const capacity = ship.units.flight.tank.spec.capacity_t;
        ship.helm.s.propellant = Math.min(capacity, ship.helm.s.propellant + capacity * rates.propellantPerSecond);
    }
}
