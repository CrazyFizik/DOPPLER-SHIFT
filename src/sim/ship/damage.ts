import { orderCoast, setFlightEffectiveness } from './flightState';
import type { SpaceShip } from './spaceShip';
import type { SubSystem } from './subsystem';
import { allUnits } from './units';

/** Game balance for a single equipment casualty on a surviving hull. */
const DAMAGE = { offlineChance: 0.4, healthLoss: 0.5 };

export function syncFlightUnits(ship: SpaceShip): void {
  const units = ship.units.flight;
  const intact = !ship.weapons.destroyed;
  const navigation = intact ? units.computer.effectiveness() : 0;
  if ((navigation === 0 && ship.helm.orderKind !== 'coast') || (navigation < 1 && ship.helm.orderKind === 'goTo')) {
    orderCoast(ship.helm);
  }
  setFlightEffectiveness(ship.helm, intact ? units.mainEngine.effectiveness() : 0, intact ? units.rcs.effectiveness() : 0);
}

/** A full repair (a tender's work): the hull to full strength and every unit back to normal. */
export function repairShip(ship: SpaceShip): void {
  if (ship.weapons.destroyed) return;
  for (const unit of allUnits(ship.units)) unit.condition = { status: 'normal', health: 1 };
  syncFlightUnits(ship);
}

/** The installed gameplay units a hit can disable, in roll order: those still working. */
export function operationalUnits(ship: SpaceShip): SubSystem[] {
  const { flight, avionics, weapons } = ship.units;
  const pds = weapons.pds.spec.set.mounts > 0 ? [weapons.pds] : [];
  return [flight.mainEngine, flight.rcs, flight.computer, avionics.sensors, avionics.radar, avionics.ew, ...pds, weapons.bay]
    .filter((unit) => unit.effectiveness() > 0);
}

/** One seeded equipment roll per surviving hit. The target is chosen among installed gameplay units. */
export function applyShipDamage(ship: SpaceShip, points: number, random: () => number): void {
  const { avionics, hull } = ship.units;
  if (ship.weapons.destroyed || points <= 0) return;
  hull.structure.hitPoints -= points;
  let casualty: SubSystem = hull.structure;
  if (!ship.weapons.destroyed) {
    const operational = operationalUnits(ship);
    if (operational.length > 0) {
      const unit = operational[Math.floor(random() * operational.length)];
      const health = random() < DAMAGE.offlineChance ? 0 : Math.max(0, unit.health - DAMAGE.healthLoss);
      unit.condition = { health, status: health > 0 ? 'damaged' : 'offline' };
      casualty = unit;
    }
  }
  ship.lastHit = { unit: casualty.spec.name, section: casualty.spec.section, status: casualty.status };
  const sensorsOut = ship.weapons.destroyed || avionics.sensors.effectiveness() === 0;
  if (sensorsOut || avionics.radar.effectiveness() === 0) {
    ship.sensors.radar.on = false;
    ship.sensors.radar.fireControlOn = false;
    ship.sensors.radar.lock = null;
    ship.sensors.radar.lockPhase = 0;
  }
  // The jammer belongs to the EW suite: only that unit takes it down.
  if (ship.weapons.destroyed || avionics.ew.effectiveness() === 0) ship.ew.jammer = false;
  syncFlightUnits(ship);
}
