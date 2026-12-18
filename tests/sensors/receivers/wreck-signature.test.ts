import { expect, test } from 'vitest';
import { applyShipDamage } from '../../../src/sim/ship/damage';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';

test.each([
  { name: 'translation', translation: 0.5, torque: 0 },
  { name: 'clockwise turn', translation: 0, torque: 0.5 },
  { name: 'counterclockwise turn', translation: 0, torque: -0.5 },
])('a wreck loses its last $name exhaust signature and applied RCS telemetry', ({ translation, torque }) => {
  const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 1 }, new PlayerHelm());
  const encounter = createEncounter(7, [ship]);
  // The last live flight step may have applied either bank when a weapon destroys the hull.
  ship.helm.thrust = 1;
  ship.helm.rcsTranslation = translation;
  ship.helm.rcsTorque = torque;
  ship.helm.rcsVector = { x: translation, y: 0 };
  ship.helm.s.vel = { x: 0.3, y: -0.2 };
  applyShipDamage(ship, 2 * ship.units.hull.structure.spec.maxIntegrity, () => 0.5);
  expect(ship.weapons.destroyed).toBe(true);

  // Drifting bypasses the flight model, so repeated snapshots must not reuse its old burn.
  for (let tick = 0; tick < 2; tick++) {
    stepEncounter(encounter, 1);
    const signature = encounter.snapshot.find(source => source.id === ship.id)!;
    expect(signature.ir).toBe(0);
    expect(signature.irClass).toBeNull();
    expect(signature.throttle).toBe(0);
    expect(ship.helm.rcsTranslation).toBe(0);
    expect(ship.helm.rcsTorque).toBe(0);
    expect(ship.helm.rcsVector ?? { x: 0, y: 0 }).toEqual({ x: 0, y: 0 });
  }
});
