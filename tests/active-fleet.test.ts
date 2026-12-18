import { expect, test } from 'vitest';
import data from '../data/ships.json';
import { SHIPS, loadoutMass_t, massBudget, readShipBlueprints } from '../src/sim/blueprints';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { fragmentDamage, validateRound } from '../src/sim/weapons/torpedoBlueprints';
import { TorpedoCatalogue } from '../src/sim/weapons/TorpedoCatalogue';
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
  ['swift', 1, 1, { sarh: 8, cmd: 0, arm: 0 }, 4],
  ['pike', 2, 1, { sarh: 16, cmd: 0, arm: 0 }, 8],
  ['ravenIIB', 2, 1, { sarh: 24, cmd: 0, arm: 0 }, 12],
  ['burevestnik', 2, 1, { sarh: 16, cmd: 8, arm: 8 }, 16],
  ['sentinel', 2, 2, { sarh: 32, cmd: 0, arm: 16 }, 81.6],
  ['herald', 4, 2, { sarh: 32, cmd: 0, arm: 16 }, 81.6],
  ['trader', 0, 0, { sarh: 0, cmd: 0, arm: 0 }, 0],
  ['bogatyr', 0, 0, { sarh: 0, cmd: 0, arm: 0 }, 0],
] as const)('%s counts each loaded item once inside the mission bay budget', (id, count, size, stock, mass) => {
  const blueprint = SHIPS[id];
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
  const { weapons } = shipView(ship);
  expect(weapons.tubes).toBe(count);
  expect(weapons.tubeLoads.filter(item => item !== null)).toHaveLength(count);
  expect(blueprint.tubeSize).toBe(size);
  expect(weapons.magazine).toBe(stock.sarh + stock.cmd + stock.arm);
  const aboard = { ...weapons.stores };
  for (const loaded of weapons.tubeLoads) if (loaded) aboard[loaded]++;
  expect(aboard).toEqual(stock);
  expect(loadoutMass_t(blueprint)).toBe(mass);
  expect(mass).toBeLessThanOrEqual(ship.units.weapons.bay.installedMass());
  expect(ship.units.hull.structure.spec.maxIntegrity).toBe(massBudget(blueprint).wet);
});

test('stock mass, fit and invalid counts are checked when reading each project', () => {
  const bp = data.ships.burevestnik;
  expect(() => readShipBlueprints({ x: { ...bp, tubes: 1, tubeSize: 2 } })).toThrow(/x.tubeSize/);
  expect(() => readShipBlueprints({ x: { ...bp, tubes: 0, tubeSize: 0 } })).toThrow(/x.loadout/);
  expect(() => readShipBlueprints({ x: { ...bp, loadout: { sarh: 0.5 } } })).toThrow(/x.loadout.sarh/);
  expect(() => readShipBlueprints({ x: { ...bp, loadout: { sarh: 53 } } })).toThrow(/x.loadout/);
  const full = readShipBlueprints({ x: { ...bp, loadout: { sarh: 52 } } }).x;
  expect(loadoutMass_t(full)).toBe(26);
  expect(massBudget(full)).toEqual(massBudget(SHIPS.burevestnik));
});

test('Resolute keeps its registered mass and stock count when spare bay mass goes into the frame', () => {
  const ship = SHIPS.sentinel;
  expect(massBudget(ship)).toMatchObject({ wet: 4_025, dry: 2_025, structure: 565 });
  expect(ship.payload.weapons_t - ship.pds.mass_t).toBe(232);
  expect(ship.payload.weapons_t - ship.pds.mass_t - loadoutMass_t(ship)).toBeCloseTo(150.4);
  expect(Object.values(SHIPS).some(bp => bp.tubeSize === eTubeSize.Heavy)).toBe(false);
});

test.each([
  // Family, layout key, size label, scale, full kg, dry kg, exhaust km/s, Δv km/s, closing km/s, damage, radius km.
  ['sarh', eTubeSize.Standard, 'S1', 1, 500, 50, 4.1258, 9.5, 6, 100, 50],
  ['arm', eTubeSize.Standard, 'S1', 1, 500, 75, 4.4805, 8.5, 4.5, 150, 75],
  ['cmd', eTubeSize.Standard, 'S1', 1, 500, 60, 4.4805, 9.5, 5.5, 125, 65],
  ['sarh', eTubeSize.Medium, 'S2', 1.5, 1_700, 170, 4.1258, 9.5, 5, 175, 65],
  ['arm', eTubeSize.Medium, 'S2', 1.5, 1_700, 255, 4.4805, 8.5, 4, 275, 100],
  ['cmd', eTubeSize.Medium, 'S2', 1.5, 1_700, 204, 4.4805, 9.5, 4.5, 225, 85],
  ['sarh', eTubeSize.Heavy, 'S3', 2, 4_000, 400, 4.1258, 9.5, 4, 300, 90],
  ['arm', eTubeSize.Heavy, 'S3', 2, 4_000, 600, 4.4805, 8.5, 3, 450, 130],
  ['cmd', eTubeSize.Heavy, 'S3', 2, 4_000, 480, 4.4805, 9.5, 3.5, 375, 110],
] as const)('%s at layout cost %d fits its catalogue size and effect budget', (type, size, label, scale, full, dry, exhaust, deltaV, cruise, damage, radius) => {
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
    expect(spec.motor.exhaust_kms).toBe(exhaust);
    expect(spec.motor.accel_kms2).toBeCloseTo((type === 'sarh' ? 0.020 : 0.016) / scale, 10);
    expect(spec.motor.cruise_kms).toBe(cruise);
    expect(spec.fuse.proximity_km).toBe(5);
    expect(spec.motor.exhaust_kms * Math.log(spec.fullMass_kg / dry)).toBeCloseTo(deltaV, 1);
    expect(spec.warhead.fragmentRadius_km).toBe(radius);
    expect(fragmentDamage(spec, 0)).toBe(damage);
    expect(fragmentDamage(spec, 5)).toBe(damage);
    expect(fragmentDamage(spec, 10)).toBe(damage / 4);
    expect(fragmentDamage(spec, radius)).toBeCloseTo(damage * (5 / radius) ** 2);
    expect(fragmentDamage(spec, radius + 0.001)).toBe(0);
  });

test('incomplete mass records and empty installations cannot borrow a standard model', () => {
  const spec = TorpedoCatalogue.Get('sarh', eTubeSize.Standard);
  expect(() => validateRound('sample', 'sarh', { ...spec, dryMass_kg: 100 })).toThrow(/sarh.dryMass_kg/);
  expect(() => TorpedoCatalogue.Get('arm', eTubeSize.None)).toThrow(/no fitted model/);
});

test('a test fit can mix all three reserve S3 families without commissioning a hull', () => {
  const source = data.ships.sentinel;
  const sample = { ...source, tubeSize: eTubeSize.Heavy, loadout: { sarh: 2, arm: 2, cmd: 2 } };
  const blueprint = readShipBlueprints({ sample }).sample;
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint }, new PlayerHelm());
  expect(loadoutMass_t(blueprint)).toBe(24);
  expect(ship.weapons.magazine).toBe(6);
  expect(ship.weapons.stores).toEqual({ sarh: 1, arm: 1, cmd: 2 });
  expect(massBudget(blueprint)).toEqual(massBudget(SHIPS.sentinel));
  const single = readShipBlueprints({ sample: { ...sample, loadout: { cmd: 2 } } }).sample;
  expect(loadoutMass_t(single)).toBe(8);
  const limit = readShipBlueprints({ sample: { ...sample, loadout: { cmd: 58 } } }).sample;
  expect(loadoutMass_t(limit)).toBe(232);
  expect(() => readShipBlueprints({ sample: { ...sample, loadout: { cmd: 59 } } })).toThrow(/sample.loadout/);
  expect(() => readShipBlueprints({ sample: { ...sample, tubes: 4 } })).toThrow(/sample.tubeSize/);
});


test('sparse navy rosters accept the actual commissioned classes without inventing heavy ships', () => {
  const designs = readShipBlueprints(Object.fromEntries(Object.entries(data.ships).filter(([id]) => ACTIVE.includes(id))));
  const fleet = readFleetProjects({
    imperial: { corvette: ['burevestnik'], auxiliary: ['bogatyr'] },
    royal: { patrolBoat: ['swift'], patrolShip: ['pike'], frigate: ['sentinel'] },
  }, designs);
  expect(fleet.combatProjects.royal.smallCraft.map(bp => bp.id)).toEqual(['swift']);
  expect(fleet.combatProjects.royal.frigate.map(bp => bp.id)).toEqual(['sentinel']);
  expect(fleet.combatProjects.royal.corvette).toEqual([]);
  expect(fleet.combatProjects.royal.destroyer).toEqual([]);
  expect(fleet.combatProjects.imperial.smallCraft).toEqual([]);
});

test.each([4, 8, 14, 40])('later rounds and %s kills keep commissioning supported Royal projects', kills => {
  const run = createSectorRun(undefined, kills);
  run.kills = kills;
  run.tier = 9;
  openRound(run);
  advanceSectorFrame(run, 1);
  const royal = run.duel.encounter.ships.filter(ship => ship.identity.side === eSide.Red);
  expect(royal.length).toBeGreaterThan(1);
  expect(royal.every(ship => ['swift', 'pike', 'ravenIIB', 'sentinel'].includes(ship.blueprint.id))).toBe(true);
  expect(run.missions.some(mission => mission.kind === eMissionKind.Convoy)).toBe(false);
  if (!run.missions.some(mission => mission.kind === eMissionKind.Strike)) {
    expect(royal.length + 1 + SECTOR_TUNING.escalation.escortBoats).toBeGreaterThan(SECTOR_TUNING.royalMax);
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
