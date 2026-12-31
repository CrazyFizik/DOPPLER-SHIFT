import { expect, test } from 'vitest';
import raw from '../data/groupTemplates.json';
import { GROUP_TEMPLATES, readGroupTemplates, rollGroup } from '../src/sim/ai/groupTemplates';
import { eGroupTemplate } from '../src/sim/ai/enums';
import { FLEET_PROJECTS } from '../src/sim/fleetBlueprints';
import { createRng } from '../src/sim/rng';
import { eFaction, eShipType } from '../src/sim/ship/enums';

const {
    Battleship: BB, Battlecruiser: BC, Carrier: CV, HeavyCruiser: CA, LightCruiser: CL,
    Destroyer: DD, Frigate: FF, Corvette: FS, PatrolCraft: PC, PatrolBoat: PB, PatrolShip: PG,
} = eShipType;

const count = (ships: eShipType[], ...classes: eShipType[]) => ships.filter(c => classes.includes(c)).length;

test('every formation exposes its description and rejects missing or blank text', () =>
{
    for (const id of Object.values(eGroupTemplate))
    {
        expect(GROUP_TEMPLATES[id].description).toBe(raw[id].description);
        for (const description of [undefined, '   '])
            expect(() => readGroupTemplates({ ...raw, [id]: { ...raw[id], description } })).toThrow(`${id}.description`);
    }
});

test.each([
    [eGroupTemplate.StrikeGroup, 'SG', [BB, CA, DD, DD], [BC, CL, CL, FF, FF, FF, PG, PG]],
    [eGroupTemplate.TacticalGroup, 'TG', [CA, DD, DD], [CL, FF, FF, FF, PG, PG]],
] as const)('%s supports the smallest and largest complete formations', (id, code, minimum, maximum) =>
{
    const template = GROUP_TEMPLATES[id];
    expect(template.code).toBe(code);
    expect(rollGroup(template, () => 0)).toEqual(minimum);
    expect(rollGroup(template, () => 0.99999)).toEqual(maximum);
    expect(rollGroup(template, () => 0.99999, type => type === CL || type === FF || type === BC))
        .toEqual(maximum.slice(0, -2));
    expect(rollGroup(template, () => 0, type => type === FF || type === PB)).toBeNull();
});

test.each([eGroupTemplate.StrikeGroup, eGroupTemplate.TacticalGroup])('%s keeps the required line distinct from the optional light escorts', id =>
{
    const random = createRng(7);
    const template = GROUP_TEMPLATES[id];
    const strike = id === eGroupTemplate.StrikeGroup;
    const light = [FS, PC, PB, PG];
    for (let i = 0; i < 200; i++)
    {
        const ships = rollGroup(template, random)!;
        expect(strike ? [BB, BC] : [CA, CL]).toContain(ships[0]);
        expect(count(ships, BB, BC)).toBe(strike ? 1 : 0);
        const cruisers = count(ships, CA, CL);
        const line = count(ships, DD, FF);
        const escorts = count(ships, ...light);
        expect(strike ? [1, 2] : [1]).toContain(cruisers);
        expect([2, 3]).toContain(line);
        expect(escorts).toBeLessThanOrEqual(2);
        expect(ships).toHaveLength((strike ? 1 : 0) + cruisers + line + escorts);
    }
    for (const escort of light)
    {
        const available = [BB, CL, FF, escort];
        expect(rollGroup(template, () => 0.99999, type => available.includes(type))?.slice(-2))
            .toEqual([escort, escort]);
    }
    expect(rollGroup(template, random, type => type !== DD && type !== FF)).toBeNull();
    expect(rollGroup(template, random, type => type !== CA && type !== CL)).toBeNull();
});

test('a Strike Group accepts either BB or BC as its sole flagship and rejects CV', () =>
{
    const flagship = (leader: eShipType) => rollGroup(GROUP_TEMPLATES[eGroupTemplate.StrikeGroup],
        () => 0, type => type === leader || type === CA || type === DD);
    expect(flagship(BB)).toEqual([BB, CA, DD, DD]);
    expect(flagship(BC)).toEqual([BC, CA, DD, DD]);
    expect(flagship(CV)).toBeNull();
});

test('a Squadron draws exactly four warships of one available type', () =>
{
    const random = createRng(3);
    const squadron = GROUP_TEMPLATES[eGroupTemplate.Squadron];
    expect(squadron.code).toBe('SQ');
    for (const type of Object.values(eShipType))
    {
        const ships = rollGroup(squadron, random, candidate => candidate === type);
        if (type === eShipType.Merchant || type === eShipType.Auxiliary) expect(ships).toBeNull();
        else expect(ships).toEqual([type, type, type, type]);
    }
    for (let i = 0; i < 100; i++)
    {
        const ships = rollGroup(squadron, random)!;
        expect(ships).toHaveLength(4);
        expect(new Set(ships).size).toBe(1);
    }
});

test('EG draws a complete escort group and never mixes its two alternatives', () =>
{
    const template = GROUP_TEMPLATES[eGroupTemplate.EscortGroup];
    expect(template.code).toBe('EG');
    expect(template.alternatives).toEqual([[FF, FS, FS], [PG, PB, PB]]);
    expect(rollGroup(template, () => 0)).toEqual([FF, FS, FS]);
    expect(rollGroup(template, () => 0.99)).toEqual([PG, PB, PB]);
    expect(rollGroup(template, () => 0.99, type => type !== PB)).toEqual([FF, FS, FS]);
    expect(rollGroup(template, () => 0, type => type !== FS)).toEqual([PG, PB, PB]);
    for (const types of [[FF, PB], [PG, FS], [PG, PC], [FF, PG], [FS, PB]])
        expect(rollGroup(template, () => 0, type => types.includes(type))).toBeNull();
    expect(rollGroup(template, () => 0, type => FLEET_PROJECTS[eFaction.SolarEmpire][type].length > 0))
        .toEqual([PG, PB, PB]);
});

test('EG rejects malformed rosters at load time', () =>
{
    const read = (alternatives: unknown) => readGroupTemplates({ ...raw, mio: { ...raw.mio, alternatives } });
    for (const bad of [[], [[FF, FS]], [[PG, PB, PC]], [[PG, 'unknown', PB]]])
        expect(() => read(bad)).toThrow(/mio\.alternatives/);
    expect(() => readGroupTemplates({ ...raw, mio: { ...raw.mio, slots: raw.tg.slots } })).toThrow(/mio/);
});

test.each([eGroupTemplate.Transport, eGroupTemplate.Garrison])('%s takes its roster from the scenario without a random draw', id =>
{
    const template = GROUP_TEMPLATES[id];
    expect(template.code).toBeNull();
    expect(template.slots).toBeNull();
    expect(rollGroup(template, () => { throw new Error('unexpected draw'); })).toBeNull();
});

test('a malformed template is refused with its file and path', () =>
{
    const bad = (slot: unknown) => readGroupTemplates({ ...raw, csg: { ...raw.csg, slots: [slot] } });
    expect(() => bad({ classes: ['dreadnought'], count: [1, 1] })).toThrow(/groupTemplates\.json.*csg\.slots\[0\]\.classes\[0\]/);
    expect(() => bad({ classes: 'any', count: [3, 1] })).toThrow(/csg\.slots\[0\]\.count/);
    expect(() => readGroupTemplates({ ...raw, tg: { ...raw.tg, code: 'SG' } })).toThrow(/tg\.code/);
    expect(() => readGroupTemplates({ ...raw, squadron: { ...raw.squadron, slots: null } })).toThrow(/squadron\.slots/);
    expect(() => readGroupTemplates({ ...raw, garrison: { ...raw.garrison, slots: raw.tg.slots } })).toThrow(/garrison\.slots/);
});
