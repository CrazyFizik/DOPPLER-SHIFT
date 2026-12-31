import { expect, test } from 'vitest';
import catalogue from '../../data/cmee.json';
import { ReadCmeeBlueprints } from '../../src/sim/weapons/catalog/CmeeBlueprints';
import { SHIPS } from '../../src/sim/blueprints';
import { SIM_DT } from '../../src/sim/clock';
import { eObjectKind } from '../../src/sim/sensors/enums';
import { createEncounter, emptyEnvironment } from '../../src/sim/ship/encounter';
import { eSection, eSide } from '../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../src/sim/ship/spaceShip';
import { setFlightStep } from '../../src/sim/ship/flightState';
import { shipView } from '../../src/sim/ship/view';
import { angleOf, sub, wrapAngle } from '../../src/sim/vec';

function rig(dt = 1, blueprint = SHIPS.burevestnik)
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
    setFlightStep(ship.helm, dt);
    ship.helm.s.heading = 2.93;
    ship.helm.s.vel = { x: -1, y: 2 };
    ship.ApplyOrder({ kind: 'coast' });
    const world = createEncounter(31, [ship], emptyEnvironment());
    const step = (s: number) => { for (let i = 0; i < Math.round(s / dt); ++i) world.Step(dt); };
    return { world, ship, step, unit: ship.Cmee };
}

test.each([1, SIM_DT].flatMap(dt => [4, 6, 8].map(charges => ({ dt, charges }))))(
    '$charges charges split evenly between moving broadsides with both guards at dt=$dt', ({ dt, charges }) =>
{
    const bp = SHIPS.burevestnik;
    const { ship, world, step, unit } = rig(dt, { ...bp, cmee: { ...bp.cmee, charges } });
    const { interval_s, rcs_m2, packs } = ship.blueprint.cmee;
    const field = () => world.environment.objects;
    const banks: number[][] = [[], []];
    ship.ApplyOrder({ kind: 'chaff' });
    expect(shipView(ship).cmee).toMatchObject({ busy: true, packs: packs - 1 });
    for (let index = 0; index < charges; ++index)
    {
        ship.ApplyOrder({ kind: 'chaff' });
        step(interval_s - dt);
        expect(field()).toHaveLength(2 * index);
        ship.helm.s.heading = wrapAngle(ship.helm.s.heading + 0.2);
        step(dt);
        const [cloud, flare] = field().slice(2 * index);
        expect(cloud).toMatchObject({ kind: eObjectKind.Chaff, initial: rcs_m2, born: interval_s * (index + 1) });
        expect(flare).toMatchObject({ kind: eObjectKind.Flare, reflectorId: cloud.id, pos: cloud.pos, vel: cloud.vel });
        expect(cloud.pos).toEqual(ship.helm.s.pos);
        const angle = wrapAngle(angleOf(sub(cloud.vel, ship.helm.s.vel)) - ship.helm.s.heading);
        expect(Math.abs(angle)).toBeGreaterThanOrEqual(Math.PI / 4);
        expect(Math.abs(angle)).toBeLessThanOrEqual(3 * Math.PI / 4);
        const slot = Math.floor((Math.abs(angle) - Math.PI / 4) * charges / Math.PI);
        banks[angle < 0 ? 0 : 1].push(slot);
    }
    const slots = Array.from({ length: charges / 2 }, (_, i) => i);
    for (const bank of banks) expect(bank.sort((a, b) => a - b)).toEqual(slots);
    expect(new Set(field().map(o => o.id)).size).toBe(2 * charges);
    step(interval_s - dt);
    ship.ApplyOrder({ kind: 'chaff' });
    expect(unit.Busy).toBe(true);
    expect(unit.Packs).toBe(packs - 1);
    step(dt);
    expect(unit.Ready).toBe(true);
    ship.ApplyOrder({ kind: 'chaff' });
    expect(unit.Packs).toBe(packs - 2);
});

test('a forecast keeps the chosen slots and guard but never shares the live cassette', () =>
{
    const { world, ship, step } = rig();
    ship.ApplyOrder({ kind: 'chaff' });
    step(5);
    const branch = world.Clone();
    const copy = branch.ships[0].Cmee;
    expect(copy).not.toBe(ship.Cmee);
    const remaining = copy.ReadyIn_s;
    expect(remaining).toBe(ship.Cmee.ReadyIn_s);
    for (let s = 0; s < remaining; ++s) branch.Step(1);
    expect(copy.Ready).toBe(true);
    expect(ship.Cmee.Busy).toBe(true);
    step(remaining);
    expect(world.environment.objects).toEqual(branch.environment.objects);
});

test('the CMEE has an independent midships fitting and an outage aborts the rest of a spent pack', () =>
{
    const { world, ship, step, unit } = rig();
    expect(unit.spec.section).toBe(eSection.Midships);
    ship.units.avionics.ew.Destroy();
    ship.ApplyOrder({ kind: 'chaff' });
    step(2);
    expect(world.environment.objects).toHaveLength(2);
    unit.ApplyFault(5);
    step(20);
    expect(world.environment.objects).toHaveLength(2);
    expect(unit.Ready).toBe(true);
    expect(unit.Packs).toBe(15);
    unit.SetSwitchedOff(true);
    ship.ApplyOrder({ kind: 'chaff' });
    expect(unit.Packs).toBe(15);
});

test('the ship and forecast agree through clock changes and a simultaneous DRFM programme', () =>
{
    const { world, ship, step } = rig();
    const { charges, interval_s } = ship.blueprint.cmee;
    const uninterrupted = world.Clone();
    const first = interval_s + 1;
    const cycle = (charges + 1) * interval_s;
    ship.ApplyOrder({ kind: 'chaff' });
    ship.ApplyOrder({ kind: 'drfm' });
    uninterrupted.ships[0].ApplyOrder({ kind: 'chaff' });
    for (let i = 0; i < cycle; ++i) uninterrupted.Step(1);
    step(first);
    for (let i = 0; i < 2 / SIM_DT; ++i) world.Step(SIM_DT);
    step(cycle - first - 2);
    expect(ship.Cmee.Ready).toBe(true);
    expect(ship.ew.drfm.activations).toBe(1);
    const releases = (objects: typeof world.environment.objects) => objects.map(o => [o.born, o.vel, o.initial]);
    expect(releases(world.environment.objects)).toEqual(releases(uninterrupted.environment.objects));
});

test('the four ejector ratings cover all eight designs independently of EW fit', () =>
{
    for (const [key, models] of [
        ['CMEE-8/240', ['swift']],
        ['CMEE-16/320', ['burevestnik', 'pike', 'ravenIIB']],
        ['CMEE-32/1600', ['sentinel']],
        ['CMEE-32/3200', ['herald', 'trader', 'bogatyr']],
    ] as const)
    {
        for (const model of models)
        {
            const { ship, unit } = rig(1, SHIPS[model]);
            const set = ship.blueprint.cmee;
            expect(set.name).toBe(key);
            expect(set.charges).toBe(8);
            expect(`CMEE-${unit.Packs}/${set.rcs_m2}`).toBe(key);
            expect(unit.installedMass()).toBe(set.mass_t);
            expect(unit.spec.section).toBe(eSection.Midships);
            expect(unit.Ready).toBe(true);
        }
    }
});

test.each([1, SIM_DT])('each charge uses the fitted lifetimes for its heat and radar return at dt=%s', dt =>
{
    const bp = SHIPS.burevestnik;
    const { ship, world, step, unit } = rig(dt, { ...bp, cmee: { ...bp.cmee, flareLife_s: 10, chaffLife_s: 40 } });
    ship.ApplyOrder({ kind: 'chaff' });
    step(4);
    unit.Abort();
    const [first, heat, second, nextHeat] = world.environment.objects;
    expect([first.expires, heat.expires, second.expires, nextHeat.expires]).toEqual([42, 12, 44, 14]);
    step(3);
    expect(heat.ir).toBeCloseTo(heat.initial! / 2);
    step(5);
    expect(world.environment.objects).not.toContain(heat);
    expect(world.environment.objects).toContain(nextHeat);
    step(10);
    expect(first.rcs / first.initial!).toBeCloseTo(Math.sqrt(0.1), 6);
    step(20);
    expect(world.environment.objects).toEqual([second]);
    step(2);
    expect(world.environment.objects).toHaveLength(0);
});

test('the CMEE catalogue rejects an unsafe cycle, an asymmetric pack, an empty magazine and invalid lifetimes', () =>
{
    for (const invalid of [{ charges: 3 }, { charges: 5 }, { charges: 10 }, { interval_s: 0 },
        { flareLife_s: 0 }, { chaffLife_s: -1 }, { flareLife_s: 2.5 }, { chaffLife_s: 1.5 },
        { flareLife_s: 10, chaffLife_s: 10 }, { flareLife_s: 11, chaffLife_s: 10 },
        { interval_s: 0.5 }, { packs: 0 }, { rcs_m2: 0 }, { eject_kms: -1 }, { mass_t: 0 }])
    {
        expect(() => ReadCmeeBlueprints({ test: { ...catalogue.standard, ...invalid } })).toThrow('cmee.json');
    }
});
