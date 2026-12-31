import { createDefaultFlight } from '../../../src/sim/ship/flightState';
import { SHIPS } from '../../../src/sim/blueprints';
import { createEncounter, type Encounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { applyOrder, createSpaceShip, PlayerHelm, type Order, type SpaceShip } from '../../../src/sim/ship/spaceShip';
import type { Contact } from '../../../src/sim/sensors/contact/Contact';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import type { ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import type { Vec2 } from '../../../src/sim/vec';

interface Actor
{
    readonly Pos: Vec2;
    readonly Vel?: Vec2;
    readonly Ship?: keyof typeof SHIPS;
    readonly Radar?: boolean;
}

/** An observer at rest and ships placed around it, all silent and coasting unless told otherwise. */
export class Scene
{
    public readonly Own: SpaceShip;
    public readonly Others: readonly SpaceShip[];
    public readonly Encounter: Encounter;
    public Time = 0;

    public constructor(actors: readonly Actor[], seed = 5, own: keyof typeof SHIPS = 'burevestnik')
    {
        this.Own = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: SHIPS[own] }, createDefaultFlight(SHIPS[own]), new PlayerHelm());
        this.Others = actors.map(({ Pos, Vel = { x: 0, y: 0 }, Ship = 'burevestnik' }, i) =>
        {
            const ship = createSpaceShip(2 + i, { side: eSide.Red, hullNumber: 20 + i, blueprint: SHIPS[Ship] }, createDefaultFlight(SHIPS[Ship]), { orders: () => [] });
            ship.helm.s = { ...ship.helm.s, pos: { ...Pos }, vel: { ...Vel }, heading: Math.PI / 2 };
            return ship;
        });
        this.Own.helm.s = { ...this.Own.helm.s, pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, heading: 0 };
        for (const [i, ship] of [this.Own, ...this.Others].entries())
        {
            ship.transponder.Switch(false);
            applyOrder(ship, { kind: 'coast' });
            applyOrder(ship, { kind: 'radar', on: i > 0 && !!actors[i - 1].Radar });
            // Two sets on one channel would drown each other.
            applyOrder(ship, { kind: 'channel', channel: i % 4 });
        }
        applyOrder(this.Own, { kind: 'mti', on: false });
        applyOrder(this.Own, { kind: 'radarRange', km: 12_000 });
        this.Encounter = createEncounter(seed, [this.Own, ...this.Others]);
    }

    public get Picture(): ContactPicture
    {
        const picture = this.Own.sensors.contacts;
        if (!(picture instanceof ContactPicture)) throw new Error('This scene needs the contact picture');
        return picture;
    }

    /** Leave one passive set or none. */
    public Listen(sets: { irst?: boolean; esm?: boolean; pcl?: boolean }): void
    {
        this.Own.Cms.Irst.SetSwitchedOff(!sets.irst);
        this.Own.Cms.Esm.SetSwitchedOff(!sets.esm);
        this.Own.Cms.Pcl.SetSwitchedOff(!sets.pcl);
    }

    public Order(order: Order): void
    {
        applyOrder(this.Own, order);
    }

    public Run(seconds: number, visit?: (time: number) => void): void
    {
        for (let i = 0; i < seconds; i++)
        {
            this.Encounter.Step(1);
            this.Time++;
            visit?.(this.Time);
        }
    }

    public Contact(index = 0): Contact | undefined
    {
        return this.Picture.Contacts.find(contact => contact.Source === this.Others[index].id);
    }

    public Record(index = 0): ContactRecord | undefined
    {
        return this.Picture.RecordByKey(this.Others[index].id);
    }

    /** Distance from the mark to the ship, km. */
    public Miss(index = 0): number
    {
        const { pos } = this.Record(index) ?? {};
        const real = this.Others[index].helm.s.pos;
        return pos ? Math.hypot(pos.x - real.x, pos.y - real.y) : Infinity;
    }
}
