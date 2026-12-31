import { canCommission, massBudget, type ShipBlueprint } from '../../sim/blueprints';
import { FACTIONS, SIDE_FACTION } from '../../sim/factions';
import { mix, createRng } from '../../sim/rng';
import { SensorTuning } from '../../sim/sensors/SensorTuning';
import { eSide, eNameStyle } from '../../sim/ship/enums';
import { setFlightStep } from '../../sim/ship/flightState';
import { SHIP_TYPES } from '../../sim/ship/registry';
import { createSpaceShip, type Controller, type SpaceShip } from '../../sim/ship/spaceShip';
import { sizeTag } from '../../sim/shipNames';
import { needsRepair, repairShip, sectionIntegrity } from '../../sim/ship/damage';
import { HULL_SECTIONS } from '../../sim/ship/subsystem';
import { allUnits } from '../../sim/ship/units';
import { Dock } from '../Dock';
import { add, sub, type Vec2 } from '../../sim/vec';
import type { SectorRun } from '../sector';
import type { Base } from '../sectorMap';
import type { CeresMarket } from './CeresMarket';
import { CERES } from './tuning';

export interface YardProgress
{
    readonly Name: string;
    readonly Seconds: number;
    readonly Stock: number;
}

/** Commission and service hulls on the three accounts. The berth must be physically occupied. */
export class CeresYard
{
    private static readonly Berth = new Dock(CERES.stationRadius, CERES.stationSpeed);
    private _nextBlue = 13;
    private readonly _berths = new Map<SpaceShip, { Port: Base; Offset: Vec2 }>();
    private readonly _visits = new Map<number, { Port: number; Since: number }>();

    public constructor(private readonly _run: SectorRun, private readonly _market: CeresMarket) {}

    public Room(count: number): boolean
    {
        let live = count;
        for (const ship of this._run.duel.encounter.ships) if (!ship.Destroyed) live++;
        return live <= CERES.shipsMax;
    }

    public Launch(flag: eSide, design: ShipBlueprint, berth: number, offset: Vec2, controller: Controller): SpaceShip
    {
        const ship = this.Commission(flag, design, berth, offset, controller);
        this.Activate(ship);
        return ship;
    }

    /** Ships held in port have permanent identities and equipment but cost no flight ticks. */
    public Commission(flag: eSide, design: ShipBlueprint, berth: number, offset: Vec2, controller: Controller): SpaceShip
    {
        if (!canCommission(design, flag)) throw new RangeError(`${design.name} requires the ${design.shipyard} shipyard`);
        const id = this._run.nextShipId++;
        const hull = flag === eSide.Red ? this._run.nextRedHull++ : flag === eSide.Blue ? this._nextBlue++ : this._run.nextNeutralHull++;
        const tag = sizeTag(massBudget(design).wet, SHIP_TYPES[design.shipType].hull);
        const style = flag === eSide.Blue ? eNameStyle.Transliterated : eNameStyle.English;
        // A warship carries its faction's prefix; a merchant carries MV, the register's motor vessel.
        const prefix = flag === eSide.Neutral ? 'MV' : FACTIONS[SIDE_FACTION[flag]].prefix;
        const name = [prefix, this._run.names.draw(style, tag, id)].filter(Boolean).join(' ');
        const ship = createSpaceShip(id, { side: flag, name, hullNumber: hull, blueprint: design }, controller);
        ship.helm.s.pos = add(this._run.map.bases[berth].pos, offset);
        ship.transponder.Switch(flag === eSide.Neutral);
        const channel = createRng(mix(mix(this._run.seed, id), 0x52414452))();
        ship.units.avionics.radar.SetChannel(Math.floor(channel * SensorTuning.radar.channels));
        return ship;
    }

    /** A laid-up escort keeps its berth even as the station moves around Ceres. */
    public Moor(ship: SpaceShip, port: Base): void
    {
        this.Clear(ship.id);
        ship.helm.s.vel = port.velocity ? { ...port.velocity } : { x: 0, y: 0 };
        if (port.velocity) this._berths.set(ship, { Port: port, Offset: sub(ship.helm.s.pos, port.pos) });
    }

    public MoveBerths(): void
    {
        for (const [ship, berth] of this._berths)
        {
            ship.helm.s.pos = add(berth.Port.pos, berth.Offset);
            ship.helm.s.vel = { ...berth.Port.velocity! };
        }
    }

    public Activate(ship: SpaceShip): void
    {
        this._berths.delete(ship);
        setFlightStep(ship.helm, 1 / this._run.simulationRate);
        this._run.duel.encounter.Join(ship);
    }

    public static Reserve(ship: SpaceShip): number
    {
        return ship.helm.s.propellant / ship.blueprint.propellant.capacity_t;
    }

    public static Alongside(ship: SpaceShip, port: Base): boolean
    {
        return CeresYard.Berth.Alongside(ship, port.pos, port.velocity);
    }

    /** Damage worth a voyage home: a fitting only a yard can restore, or a section close to giving way. */
    public static Worn(ship: SpaceShip): boolean
    {
        return allUnits(ship.units).some(unit => unit.worn || unit.destroyed)
            || HULL_SECTIONS.some(section => sectionIntegrity(ship, section) < CERES.refitIntegrity);
    }

    public static NeedsStores(ship: SpaceShip): boolean
    {
        return needsRepair(ship) || Dock.NeedsStores(ship, CERES.refitReserve);
    }

    public Visit(ship: SpaceShip, port: Base, time: number, required: boolean): boolean
    {
        if (ship.Destroyed || !CeresYard.Alongside(ship, port))
        {
            this._visits.delete(ship.id);
            return false;
        }
        const visit = this._visits.get(ship.id);
        if (!visit || visit.Port !== port.id)
        {
            this._visits.set(ship.id, { Port: port.id, Since: time });
            return false;
        }
        if (time - visit.Since < CERES.serviceSeconds) return false;
        if (required && CeresYard.NeedsStores(ship))
        {
            if (!this._market.Service(port.id, ship.identity.side)) return false;
            Dock.Restock(ship);
            repairShip(ship);
        }
        this._visits.delete(ship.id);
        return true;
    }

    public Progress(id: number, time: number): YardProgress | null
    {
        const visit = this._visits.get(id);
        if (!visit) return null;
        return { Name: this._run.map.bases[visit.Port].name, Stock: this._market.Stock(visit.Port),
            Seconds: Math.min(CERES.serviceSeconds, Math.max(0, time - visit.Since)) };
    }

    public Clear(id: number): void
    {
        this._visits.delete(id);
    }
}
