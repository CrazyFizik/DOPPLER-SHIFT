import { expect, test } from 'vitest';
import { eTubeSize } from '../src/sim/ship/enums';
import { TorpedoAssembly, type RoundParts } from '../src/sim/weapons/catalog/TorpedoAssembly';
import { resolveParts, ROUND_PLANS } from '../src/sim/weapons/catalog/torpedoParts';
import { TORPEDO_SIZES, TORPEDO_TYPES, TORPEDOES, TorpedoCatalogue } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { fragmentDamage } from '../src/sim/weapons/physics/fragmentation';
import type { TorpedoType } from '../src/sim/weapons/catalog/TorpedoBlueprint';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';

const small = TORPEDO_SIZES[eTubeSize.Standard];
const fit = (family: TorpedoType) => resolveParts('test', family, ROUND_PLANS[family], small);
const reference = fit('sarh');
const assembly = new TorpedoAssembly(reference);

test('all twelve fits account for every kilogram and derive thrust, impulse and fragment mass', () => {
  for (const size of [eTubeSize.Standard, eTubeSize.Medium, eTubeSize.Heavy] as const) {
    for (const family of TORPEDO_TYPES) {
      const round = TorpedoCatalogue.Get(family, size);
      const { tank, motor, warhead } = round;
      const equipment = motor.mass_kg + tank.shell_kg + round.structure_kg + round.seekerMass_kg
        + (round.link?.mass_kg ?? 0) + round.computer_kg + round.battery_kg;
      expect(round.dryMass_kg).toBeCloseTo(equipment + warhead.mass_kg, 8);
      expect(round.fullMass_kg).toBeCloseTo(tank.propellant_kg + round.dryMass_kg, 8);
      expect(round.fullMass_kg).toBe(TorpedoCatalogue.Size(size).fullMass_kg);
      expect(motor.thrust_kN).toBeCloseTo(motor.mass_kg * motor.thrustToWeight * .00980665, 10);
      expect(motor.accel_kms2).toBeCloseTo(motor.thrust_kN / round.fullMass_kg, 10);
      expect(motor.deltaV_kms).toBeCloseTo(motor.exhaust_kms * Math.log(round.fullMass_kg / round.dryMass_kg), 10);
      expect(warhead.fragmentMass_kg).toBeCloseTo(warhead.mass_kg + .5 * equipment, 8);
      expect(Object.isFrozen(motor)).toBe(true);
      expect(Object.isFrozen(round.seeker)).toBe(true);
    }
    const cmd = TorpedoCatalogue.Get('cmd', size);
    const arm = TorpedoCatalogue.Get('arm', size);
    const sarh = TorpedoCatalogue.Get('sarh', size);
    const dual = TorpedoCatalogue.Get('dual', size);
    expect(sarh.seeker.semiActive).toBeDefined();
    expect(sarh.seeker.active).toBeUndefined();
    expect(dual.seeker.active).toBeDefined();
    expect(dual.seeker.semiActive).toEqual(sarh.seeker.semiActive);
    expect(dual).toMatchObject({ motor: sarh.motor, tank: sarh.tank, warhead: sarh.warhead, fuse: sarh.fuse,
      seekerGeometry: sarh.seekerGeometry, link: sarh.link, law: sarh.law, dryMass_kg: sarh.dryMass_kg });
    expect(cmd.seekerMass_kg).toBe(0);
    expect(Object.keys(cmd.seeker)).toEqual([]);
    expect(cmd.link).not.toBeNull();
    for (const seeker of [arm, sarh, dual]) expect(seeker.link).toBeNull();
    expect(sarh.seekerMass_kg).toBe(14);
    expect(dual.seekerMass_kg).toBe(14);
    expect(cmd.warhead.damage).toBeGreaterThan(arm.warhead.damage);
    expect(arm.warhead.damage).toBeGreaterThan(sarh.warhead.damage);
  }
});

test('the selected plan sets the closing reference without changing motor, mass or impulse', () => {
  for (const family of TORPEDO_TYPES) {
    const { approachFraction: issued, ...plan } = ROUND_PLANS[family];
    expect(issued).toBe(family === 'cmd' ? 0.25 : 0.5);
    const assemble = (approachFraction: number) =>
      assembly.Assemble(resolveParts('test', family, { ...plan, approachFraction }, small));
    const stock = assembly.Assemble(fit(family));
    expect(stock.approachFraction).toBe(issued);
    const fallback = assembly.Assemble(resolveParts('test', family, plan, small));
    expect(fallback.approachFraction).toBe(0.5);
    expect(fallback).toEqual(assemble(0.5));
    for (const fraction of [0.25, 0.5]) {
      expect(assemble(fraction)).toEqual({ ...stock, approachFraction: fraction,
        motor: { ...stock.motor, cruise_kms: stock.motor.deltaV_kms * fraction } });
    }
    for (const invalid of [0, -0.1, 1.01, NaN, Infinity]) {
      expect(() => assemble(invalid)).toThrow(/approachFraction/);
    }
  }
});

test('exchanging only guidance hardware changes payload and preserves the same motor and tank', () => {
  const ratings = (which: TorpedoType) => {
    const option = fit(which);
    return assembly.Assemble({ ...fit('cmd'), computer: option.computer, seeker: option.seeker, link: option.link });
  };
  const [cmd, arm, sarh] = [ratings('cmd'), ratings('arm'), ratings('sarh')];
  expect(cmd.motor).toEqual(arm.motor);
  expect(arm.motor).toEqual(sarh.motor);
  expect(cmd.warhead.mass_kg - arm.warhead.mass_kg).toBeCloseTo(7, 9);
  expect(cmd.warhead.damage).toBeGreaterThan(arm.warhead.damage);
  expect(arm.warhead.damage).toBeGreaterThan(sarh.warhead.damage);
  const fuel = assembly.Assemble({ ...fit('cmd'), tank: fit('sarh').tank });
  expect(fuel.motor.deltaV_kms).toBeGreaterThan(cmd.motor.deltaV_kms);
  expect(fuel.warhead.damage).toBeLessThan(arm.warhead.damage);
});

test('a wider field spends the same total weight and velocity is relative to the exposed hull', () => {
  const baseline = TORPEDOES.sarh;
  const wide = assembly.Assemble({ ...reference, warhead: { fragmentRadius_km: 80 } });
  const weight = (r: typeof wide) => r.warhead.damage * (1 + 2 * Math.log(r.warhead.fragmentRadius_km / r.fuse.proximity_km));
  expect(weight(wide)).toBeCloseTo(weight(baseline), 8);
  expect(fragmentDamage(baseline, 5, 7)).toBe(100);
  expect(fragmentDamage(wide, 5)).toBeLessThan(100);
  expect(fragmentDamage(wide, 60)).toBeGreaterThan(0);
  expect(fragmentDamage(baseline, 60)).toBe(0);
  const eject = WEAPON_TUNING.assembly.dispersionSpeed_kms;
  expect(fragmentDamage(baseline, 0, 10) / fragmentDamage(baseline, 0, 3)).toBeCloseTo((100 + eject ** 2) / (9 + eject ** 2), 10);
});

test('a part list cannot create mass, an unfitted guidance channel or an impossible fuse', () => {
  const build = (changes: Partial<RoundParts>) => assembly.Assemble({ ...reference, ...changes });
  expect(() => build({ motor: { ...reference.motor, mass_kg: 500 } })).toThrow();
  expect(() => build({ tank: { ...reference.tank, propellant_kg: -5 } })).toThrow();
  expect(() => build({ seeker: null })).toThrow();
  expect(build({ seeker: { ...reference.seeker!, receivers: {
    semiActive: reference.seeker!.receivers.semiActive,
  } } }).seeker.active).toBeUndefined();
  expect(() => build({ link: fit('cmd').link })).toThrow(/command/i);
  expect(() => assembly.Assemble({ ...fit('cmd'), seeker: fit('arm').seeker })).toThrow(/command/i);
  expect(() => resolveParts('fixture', 'arm', { ...ROUND_PLANS.arm, channels: ['active'] }, small)).toThrow(/channel/i);
  expect(() => resolveParts('fixture', 'sarh', { ...ROUND_PLANS.sarh, channels: ['semiActive', 'semiActive'] }, small)).toThrow(/channel/i);
  expect(() => assembly.Assemble({ ...fit('arm'), seeker: { ...fit('arm').seeker!, receivers: {} } })).toThrow(/receiver/i);
  expect(() => build({ computer: { ...reference.computer, navigationConstant: NaN } })).toThrow(/navigation/i);
  expect(() => build({ fuse: { ...reference.fuse, proximity_km: 51 } })).toThrow();
  for (const limit of [NaN, 4, 5, 50, 51]) {
    expect(() => build({ fuse: { ...reference.fuse, closestApproach_km: limit } })).toThrow();
  }
  const early = build({ fuse: { ...reference.fuse, closestApproach_km: 15 } });
  expect(early.warhead).toEqual(build({}).warhead);
  expect(() => build({ motor: { ...reference.motor, thrustToWeight: 49 } })).toThrow();
  expect(() => resolveParts('fixture', 'test', { ...ROUND_PLANS.arm, tank: 'absent' }, small)).toThrow(/test.tank/);
});

test('a partial burn leaves the mass implied by the single remaining impulse budget', () => {
  const pos = { x: 0, y: 0 }, vel = { ...pos };
  const round = Torpedo.Launch(10, { type: 'sarh', size: eTubeSize.Standard, trackNumber: 3, launchNumber: 1,
    ownerId: 1, launched: 0, pos, vel, aim: { bearing: { Angle_rad: 0, Rate_rad_s: null }, time: 0 } });
  const spec = TORPEDOES.sarh;
  expect(round.PropellantKg).toBe(spec.tank.propellant_kg);
  round.AdvanceFlight(1, 1);
  expect(round.PropellantKg).toBeLessThan(spec.tank.propellant_kg);
  expect(round.PropellantKg).toBeCloseTo(spec.dryMass_kg * Math.expm1(round.deltaVLeft / spec.motor.exhaust_kms), 7);
});
