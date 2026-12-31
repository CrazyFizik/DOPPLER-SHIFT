import type { SpaceShip } from '../sim/ship/spaceShip';
import type { Vec2 } from '../sim/vec';
import { TORPEDO_TYPES } from '../sim/weapons/catalog/TorpedoCatalogue';
import type { TorpedoType } from '../sim/weapons/catalog/TorpedoBlueprint';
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

    public static NeedsStores(ship: SpaceShip, fuelThreshold: number): boolean
    {
        return ship.helm.s.propellant < ship.units.flight.tank.spec.capacity_t * fuelThreshold
            || ship.Cmee.Missing > 0
            || ship.Pds.Total < ship.Pds.Capacity
            || TORPEDO_TYPES.some(type => ship.Bay.Missing(type) > 0);
    }

    /** Credit loaded tubes and mounted ammunition against the ship's loadout. */
    public static Restock(ship: SpaceShip): void
    {
        for (const type of TORPEDO_TYPES) ship.ReceiveRounds(type, ship.Bay.Missing(type));
        ship.Cmee.Supply(ship.Cmee.Missing);
        ship.Pds.Supply(ship.Pds.Capacity);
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
            const missing = ship.Bay.Missing(type);
            if (missing <= largest) continue;
            next = type;
            largest = missing;
        }
        if (next && ++clocks.torpedoClock_s >= rates.torpedo_s)
        {
            clocks.torpedoClock_s = 0;
            ship.ReceiveRounds(next, 1);
        }
        if (ship.Cmee.Missing > 0 && ++clocks.chaffClock_s >= rates.chaff_s)
        {
            clocks.chaffClock_s = 0;
            ship.Cmee.Supply(1);
        }
        ship.Pds.Supply(rates.pdcPerSecond);
        const capacity = ship.units.flight.tank.spec.capacity_t;
        ship.helm.s.propellant = Math.min(capacity, ship.helm.s.propellant + capacity * rates.propellantPerSecond);
    }
}
