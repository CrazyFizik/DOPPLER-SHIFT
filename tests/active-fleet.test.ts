import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { SHIPS, loadoutMass_t, massBudget, readShipBlueprints } from '../src/sim/blueprints';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { fragmentDamage } from '../src/sim/weapons/physics/fragmentation';
import { TorpedoAssembly } from '../src/sim/weapons/catalog/TorpedoAssembly';
import { TorpedoCatalogue } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { readFleetProjects } from '../src/sim/fleetBlueprints';
import { advanceSectorFrame, createSectorRun, openMission, openRound, requestService, sendSos, SECTOR_TUNING } from '../src/game/sector';
import { eMissionKind, eServiceKind } from '../src/game/enums';
import { eShipType, eSide, eTubeSize } from '../src/sim/ship/enums';

/** SOS, then Fleet Command's answer at once: the tug puts out. */
function sosAnswered(run: Parameters<typeof sendSos>[0]): void {
  sendSos(run);
  if (!run.sos) return;
  run.sos.reply_s = 0;
  advanceSectorFrame(run, run.simulationRate);
}

const ACTIVE = ['bogatyr', 'burevestnik', 'herald', 'pike', 'ravenIIB', 'sentinel', 'swift', 'trader'];

test('the playable catalogue contains only the eight commissioned projects', () => {
  expect(Object.keys(SHIPS).sort()).toEqual(ACTIVE);
});

test.each([
  ['swift', 1, 1, { sarh: 8, dual: 0, cmd: 0, arm: 0 }, 8, [240, 240, 240]],
  ['pike', 2, 1, { sarh: 16, dual: 0, cmd: 0, arm: 0 }, 16, [260, 350, 310]],
  ['ravenIIB', 2, 1, { sarh: 24, dual: 0, cmd: 0, arm: 0 }, 24, [330, 390, 390]],
  ['burevestnik', 2, 1, { sarh: 0, dual: 16, cmd: 8, arm: 8 }, 32, [370, 460, 370]],
  ['sentinel', 2, 2, { sarh: 0, dual: 32, cmd: 0, arm: 16 }, 168, [1000, 1200, 1000]],
  ['herald', 4, 2, { sarh: 0, dual: 32, cmd: 0, arm: 16 }, 168, [2300, 2300, 2300]],
  ['trader', 0, 0, { sarh: 0, dual: 0, cmd: 0, arm: 0 }, 0, [550, 1100, 550]],
  ['bogatyr', 0, 0, { sarh: 0, dual: 0, cmd: 0, arm: 0 }, 0, [760, 1500, 760]],
] as const)('%s counts each loaded item once inside the mission bay budget and holds its points', (id, count, size, stock, mass, points) => {
  const blueprint = SHIPS[id];
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
  const { weapons } = shipView(ship);
  expect(weapons.tubes).toBe(count);
  expect(weapons.tubeLoads.filter(item => item !== null)).toHaveLength(count);
  expect(blueprint.tubeSize).toBe(size);
  expect(weapons.magazine).toBe(stock.sarh + stock.dual + stock.cmd + stock.arm);
  const aboard = { ...weapons.stores };
  for (const loaded of weapons.tubeLoads) if (loaded) aboard[loaded]++;
  expect(aboard).toEqual(stock);
  expect(weapons.tubeLoads).toEqual(stock.dual
    ? (count === 4 ? ['dual', 'arm', 'dual', 'arm'] : ['dual', 'arm'])
    : Array<string>(count).fill('sarh'));
  expect(loadoutMass_t(blueprint)).toBe(mass);
  expect(mass).toBeLessThanOrEqual(ship.units.weapons.bay.installedMass());
  expect(Object.values(ship.units.hull.structure.spec.sectionIntegrity)).toEqual(points);
});

test('stock mass, fit and invalid counts are checked when reading each project', () => {
  const bp = data.ships.burevestnik;
  expect(() => readShipBlueprints({ x: { ...bp, tubes: 1, tubeSize: 2 } })).toThrow(/x.tubeSize/);
  expect(() => readShipBlueprints({ x: { ...bp, tubes: 0, tubeSize: 0 } })).toThrow(/x.loadout/);
  expect(() => readShipBlueprints({ x: { ...bp, loadout: { sarh: 0.5 } } })).toThrow(/x.loadout.sarh/);
  expect(() => readShipBlueprints({ x: { ...bp, loadout: { sarh: 49 } } })).toThrow(/x.loadout/);
  const full = readShipBlueprints({ x: { ...bp, loadout: { sarh: 48 } } }).x;
  expect(loadoutMass_t(full)).toBe(48);
  expect(massBudget(full)).toEqual(massBudget(SHIPS.burevestnik));
});

test('Resolute keeps its registered mass and stock count when frame mass goes into the bay', () => {
  const ship = SHIPS.sentinel;
  expect(massBudget(ship)).toMatchObject({ wet: 3_675, dry: 1_839, structure: 400 });
  expect(ship.payload.weapons_t - ship.pds.mass_t - ship.cmee.mass_t).toBe(252);
  expect(ship.payload.weapons_t - ship.pds.mass_t - ship.cmee.mass_t - loadoutMass_t(ship)).toBeCloseTo(84);
  expect(Object.values(SHIPS).some(bp => bp.tubeSize === eTubeSize.Heavy)).toBe(false);
});

test.each([
  // Family, layout, label, scale, full and dry kg, payload kg, acceleration km/s², points at 7 km/s, radius km.
  ['sarh', eTubeSize.Standard, 'S1', 1, 1000, 150, 13.400, 0.04020726500000, 100.000000, 50],
  ['dual', eTubeSize.Standard, 'S1', 1, 1000, 150, 13.400, 0.04020726500000, 100.000000, 50],
  ['arm', eTubeSize.Standard, 'S1', 1, 1000, 187.5, 74.250, 0.03187161250000, 160.189719, 50],
  ['cmd', eTubeSize.Standard, 'S1', 1, 1000, 187.5, 81.250, 0.03187161250000, 164.473684, 50],
  ['sarh', eTubeSize.Medium, 'S2', 1.5, 3500, 525, 213.960, 0.02680493673000, 395.081351, 75],
  ['dual', eTubeSize.Medium, 'S2', 1.5, 3500, 525, 213.960, 0.02680493673000, 395.081351, 75],
  ['arm', eTubeSize.Medium, 'S2', 1.5, 3500, 656.25, 390.995, 0.02124792846000, 559.904419, 75],
  ['cmd', eTubeSize.Medium, 'S2', 1.5, 3500, 656.25, 397.995, 0.02124792846000, 563.646935, 75],
  ['sarh', eTubeSize.Heavy, 'S3', 2, 8000, 1200, 642.870, 0.02010338733375, 904.197478, 100],
  ['dual', eTubeSize.Heavy, 'S3', 2, 8000, 1200, 642.870, 0.02010338733375, 904.197478, 100],
  ['arm', eTubeSize.Heavy, 'S3', 2, 8000, 1500, 1015.330, 0.01593605141625, 1234.137538, 100],
  ['cmd', eTubeSize.Heavy, 'S3', 2, 8000, 1500, 1022.330, 0.01593605141625, 1237.572062, 100],
] as const)('%s at layout cost %d fits its catalogue size and effect budget', (type, size, label, scale, full, dry, payload, accel, damage, radius) => {
    const deltaV = 4.4805 * Math.log(full / dry);
    const spec = TorpedoCatalogue.Get(type, size);
    const standard = TorpedoCatalogue.Get(type, eTubeSize.Standard);
    expect(TorpedoCatalogue.Size(size)).toMatchObject({ code: label, linearScale: scale, fullMass_kg: full });
    const suffix = size === eTubeSize.Standard ? '' : '-' + label.slice(1);
    expect(spec.code).toBe(type.toUpperCase() + suffix);
    expect(TorpedoCatalogue.ForRound({ type, size })).toBe(spec);
    expect(spec.seeker).toEqual(standard.seeker);
    expect(spec.fullMass_kg).toBe(full);
    expect(spec.dryMass_kg).toBe(dry);
    expect(spec.dryMass_kg / full).toBeCloseTo(standard.dryMass_kg / standard.fullMass_kg);
    expect(spec.motor.deltaV_kms).toBe(deltaV);
    expect(spec.motor.exhaust_kms).toBe(4.4805);
    expect(spec.motor.accel_kms2).toBeCloseTo(accel, 12);
    expect(spec.warhead.mass_kg).toBeCloseTo(payload, 8);
    const fraction = type === 'cmd' ? 0.25 : 0.5;
    expect(spec.approachFraction).toBe(fraction);
    expect(spec.motor.cruise_kms).toBe(deltaV * fraction);
    expect(spec.fuse.proximity_km).toBe(5);
    expect(spec.fuse).toEqual({ proximity_km: 5, closestApproach_km: 20 });
    expect(spec.warhead.fragmentRadius_km).toBe(radius);
    expect(fragmentDamage(spec, 0)).toBeCloseTo(damage, 5);
    expect(fragmentDamage(spec, 5)).toBeCloseTo(damage, 5);
    expect(fragmentDamage(spec, 10)).toBeCloseTo(damage / 4, 5);
    expect(fragmentDamage(spec, radius)).toBeCloseTo(damage * (5 / radius) ** 2);
    expect(fragmentDamage(spec, radius + 0.001)).toBe(0);
  });

test('incomplete mass records and empty installations cannot borrow a standard model', () => {
  const spec = TorpedoCatalogue.Get('sarh', eTubeSize.Standard);
  expect(() => TorpedoAssembly.Validate('sample', 'sarh', { ...spec, dryMass_kg: 50 })).toThrow(/sarh.dryMass_kg/);
  expect(() => TorpedoCatalogue.Get('arm', eTubeSize.None)).toThrow(/no fitted model/);
});

test('a test fit can mix all four reserve S3 families without commissioning a hull', () => {
  const source = data.ships.sentinel;
  const sample = { ...source, tubeSize: eTubeSize.Heavy, loadout: { sarh: 1, dual: 1, arm: 2, cmd: 2 } };
  const blueprint = readShipBlueprints({ sample }).sample;
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
  expect(loadoutMass_t(blueprint)).toBe(48);
  expect(ship.Bay.Total).toBe(6);
  expect(ship.Bay.Stores).toEqual({ sarh: 0, dual: 0, arm: 2, cmd: 2 });
  expect(massBudget(blueprint)).toEqual(massBudget(SHIPS.sentinel));
  const single = readShipBlueprints({ sample: { ...sample, loadout: { cmd: 2 } } }).sample;
  expect(loadoutMass_t(single)).toBe(16);
  const limit = readShipBlueprints({ sample: { ...sample, loadout: { cmd: 31 } } }).sample;
  expect(loadoutMass_t(limit)).toBe(248);
  expect(() => readShipBlueprints({ sample: { ...sample, loadout: { cmd: 32 } } })).toThrow(/sample.loadout/);
  expect(() => readShipBlueprints({ sample: { ...sample, tubes: 4 } })).toThrow(/sample.tubeSize/);
});


test('sparse navy rosters accept the actual commissioned classes without inventing heavy ships', () => {
  const designs = readShipBlueprints(Object.fromEntries(Object.entries(data.ships).filter(([id]) => ACTIVE.includes(id))));
  const fleet = readFleetProjects({
    martianRepublic: { corvette: ['burevestnik'], auxiliary: ['bogatyr'] },
    solarEmpire: { patrolBoat: ['swift'], patrolShip: ['pike'], frigate: ['sentinel'] },
  }, designs);
  expect(fleet.combatProjects.solarEmpire.smallCraft.map(bp => bp.id)).toEqual(['swift']);
  expect(fleet.combatProjects.solarEmpire.frigate.map(bp => bp.id)).toEqual(['sentinel']);
  expect(fleet.combatProjects.solarEmpire.corvette).toEqual([]);
  expect(fleet.combatProjects.solarEmpire.destroyer).toEqual([]);
  expect(fleet.combatProjects.martianRepublic.smallCraft).toEqual([]);
});

test.each([4, 8, 14, 40])('later rounds and %s kills keep commissioning supported Earth projects', kills => {
  const run = createSectorRun(undefined, kills);
  run.kills = kills;
  run.tier = 9;
  openRound(run);
  advanceSectorFrame(run, 1);
  const empire = run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red);
  expect(empire.length).toBeGreaterThan(1);
  expect(empire.every(ship => ['swift', 'pike', 'ravenIIB', 'sentinel'].includes(ship.blueprint.id))).toBe(true);
  expect(run.missions.some(mission => mission.kind === eMissionKind.Convoy)).toBe(false);
  if (!run.missions.some(mission => mission.kind === eMissionKind.Strike)) {
    expect(empire.length + 1 + SECTOR_TUNING.escalation.escortBoats).toBeGreaterThan(SECTOR_TUNING.empireMax);
    expect(run.nextReinforcementAt).toBe(SECTOR_TUNING.escalation.reinforcementFrom);
  }
  expect(run.over).toBe(false);
});

test('seeded search patrols can commission either Raven design', () =>
{
  const leaders = new Set<string>();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8])
  {
    const run = createSectorRun(undefined, seed);
    openMission(run, [6_000, 9_000], 'searcher');
    const leader = run.duel.encounter.ships.find(ship => ship.blueprint.shipType === eShipType.PatrolShip);
    expect(leader, `seed ${seed}`).toBeDefined();
    leaders.add(leader!.blueprint.id);
  }
  expect([...leaders].sort()).toEqual(['pike', 'ravenIIB']);
});

test('the reduced catalogue preserves supply, repair and the commissioned SOS tug', () => {
  const run = createSectorRun();
  run.duel.player.helm.s.pos = { x: 2_000, y: 0 };
  expect(requestService(run, eServiceKind.Supply)).toBe(true);
  expect(requestService(run, eServiceKind.Repair)).toBe(true);
  expect(run.services.supply).toBeDefined();
  expect(run.services.repair).toBeDefined();
  sosAnswered(run);
  const tug = run.duel.encounter.ships.find(ship => ship.id === run.tugShipId)!;
  expect(tug.blueprint).toBe(SHIPS.bogatyr);
  expect(tug.identity.side).toBe(eSide.Blue);
});
