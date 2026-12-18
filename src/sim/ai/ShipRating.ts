import { massBudget, SHIPS, type ShipBlueprint } from '../blueprints';
import { powerAvailable } from '../ship/units';
import type { SpaceShip } from '../ship/spaceShip';

/** Relative cost of committing a ship to a distant naval duty. A fresh corvette is 100. */
export class ShipRating
{
    private constructor() {}

    private static readonly Weights = { Mission: 0.30, Observation: 0.20, Structure: 0.20, Endurance: 0.30 };
    private static readonly Reserve = 0.3;

    private static Endurance(bp: ShipBlueprint): number
    {
        return bp.thruster.engine.exhaustVelocity_kms * Math.log(massBudget(bp).massRatio);
    }

    /** The equipment allocations are proxies. Unarmed carriers and auxiliaries add no combat cover. */
    public static Design(bp: ShipBlueprint): number
    {
        if (bp.payload.weapons_t === 0) return 0;
        const ref = SHIPS.burevestnik;
        const w = ShipRating.Weights;
        return Math.round(100 * (
            w.Mission * Math.sqrt(bp.payload.weapons_t / ref.payload.weapons_t)
            + w.Observation * Math.sqrt(bp.payload.sensors_t / ref.payload.sensors_t)
            + w.Structure * Math.sqrt(bp.structure.mass_t / ref.structure.mass_t)
            + w.Endurance * ShipRating.Endurance(bp) / ShipRating.Endurance(ref)
        ));
    }

    /** Reported by the ship. Opposing commanders may estimate a design, never its hidden readiness. */
    public static Available(ship: SpaceShip): number
    {
        if (ship.weapons.destroyed || !powerAvailable(ship.units)) return 0;
        const readiness = Math.min(1, ship.helm.s.propellant / (ship.blueprint.propellant.capacity_t * ShipRating.Reserve),
            ship.units.flight.mainEngine.effectiveness(), ship.units.flight.computer.effectiveness());
        const sensors = ship.units.avionics;
        const detection = (sensors.radar.effectiveness() + sensors.irst.effectiveness() + sensors.esm.effectiveness()) / 3;
        const coordination = (sensors.cms.effectiveness() + sensors.comms.effectiveness()) / 2;
        const mission = (ship.units.weapons.bay.effectiveness() + ship.units.weapons.pds.effectiveness()) / 2;
        const penalty = ShipRating.Weights.Observation * (1 - detection * coordination)
            + ShipRating.Weights.Mission * (1 - mission);
        return Math.round(ShipRating.Design(ship.blueprint) * ship.units.hull.structure.integrityFraction * readiness * (1 - penalty));
    }
}
