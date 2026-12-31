import { add, length, sub, type Vec2 } from '../../sim/vec';
import { Cruise } from '../../sim/ai/cruise';
import { DefenceSearch } from '../../sim/ai/DefenceSearch';
import { DecisionClock, SIM_DT } from '../../sim/clock';
import type { Controller, Order, SpaceShip } from '../../sim/ship/spaceShip';
import type { Assignment } from './Assignment';
import { Passage } from './Passage';

/** The commercial helm uses the same drive, propellant and pilot as the commissioned hulls. */
export class CivilCaptain
{
    private readonly _cruise = new Cruise();
    private readonly _defenceSearch = new DefenceSearch();
    private static readonly DecisionSeconds = 5;
    private readonly _clock = new DecisionClock(CivilCaptain.DecisionSeconds);
    private _task: Assignment | null = null;
    private _convoy: { Carrier: SpaceShip; Offset: Vec2; Point: Vec2; Speed: number } | null = null;

    public get Task(): Assignment | null { return this._task; }
    public get Joined(): boolean { return this._convoy !== null; }
    public get Helm(): Controller { return { orders: (ship, dt) => this._defenceSearch.Review(ship, this.Fly(ship, dt)) }; }

    public Command(order: Assignment | null): void
    {
        this._task = order;
        this._convoy = null;
        this._cruise.reset();
    }

    /** After rendezvous the two captains share the convoy's next berth and economic speed. */
    public Join(carrier: SpaceShip, offset: Vec2, point: Vec2): void
    {
        this._convoy = { Carrier: carrier, Offset: offset, Point: point, Speed: Passage.Speed(carrier.blueprint) };
        this._cruise.reset();
    }

    private Fly(ship: SpaceShip, dt = SIM_DT): Order[]
    {
        if (this._clock.advance(dt) === undefined) return [];
        if (!this._task) return ship.helm.orderKind === 'coast' ? [] : [{ kind: 'coast' }];
        if (this._convoy)
        {
            const { Carrier: carrier, Point: point, Offset: offset, Speed: speed } = this._convoy;
            const { pos, vel } = carrier.helm.s;
            const range = length(sub(pos, ship.helm.s.pos));
            // With no live motion sample the escort can still fly the agreed leg to the berth.
            if (!carrier.Destroyed && carrier.units.avionics.comms.Reaches(ship.units.avionics.comms, range))
            {
                return [{ kind: 'station', leader: carrier.id, point: add(pos, offset), velocity: { ...vel },
                    speed, interval: CivilCaptain.DecisionSeconds }];
            }
            return this._cruise.to(ship, point, speed);
        }
        return this._cruise.to(ship, this._task.Offer.Point, Passage.Speed(ship.blueprint));
    }
}
