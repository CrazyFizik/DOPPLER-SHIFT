import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { sandboxEnvironment } from '../../src/game/sandboxScene';
import { AiCaptain, HUNTER_TUNING } from '../../src/sim/ai/hunter';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm, type Order } from '../../src/sim/ship/spaceShip';
import type { Track } from '../../src/sim/sensors/tracker';
import { REFERENCE_BLUEPRINT } from './radar';
import { eShipTypeCode, eSide, eFleetClass } from '../../src/sim/ship/enums';
import { eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';

/** `reaction_s: 0`: the crew has its fire solution at once, for trials of what it fires. */
export function fixture(options: { reaction_s?: number; seed?: number } = {}) {
  const patrol = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 750 }];
  const captain = new AiCaptain(patrol, 0, options.seed ?? 1, options);
  // Loader and salvo rules are tested on a four-tube corvette, whatever the current design carries.
  const ship = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { fast: 10, arm: 6 } } }, captain);
  // FAST in every tube to start, the magazine adjusted (a ship sails with the types in turn).
  for (const tube of ship.weapons.tubes) {
    if (tube.loaded === 'arm') {
      ship.weapons.stores.arm++;
      ship.weapons.stores.fast--;
    }
    tube.load = 'fast';
    tube.loaded = 'fast';
  }
  return { patrol, ship, captain };
}

export function onWatchDuel(options: { reaction_s?: number } = {}) {
  const playerHelm = new PlayerHelm();
  // Identity logic, not sensor pace: both ships carry the fast reference radar.
  const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11, blueprint: REFERENCE_BLUEPRINT }, playerHelm);
  const patrol = [{ x: 6000, y: 3000 }, { x: 3000, y: 6000 }];
  const raider = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: REFERENCE_BLUEPRINT }, new AiCaptain(patrol, 0, 1, options));
  raider.helm.s.pos = patrol[0];
  const encounter = createEncounter(1, [player, raider], sandboxEnvironment());
  return { player, playerHelm, raider, encounter };
}

export const stepHunterDuel = (duel: ReturnType<typeof onWatchDuel>) => stepEncounter(duel.encounter, SIM_DT);

/** Ticks between two of the captain's decisions. */
export const DECIDE_TICKS = Math.round(HUNTER_TUNING.decide_s / SIM_DT);

/**
 * Every order of the captain's next `count` decisions. Each takes a whole decision period: the
 * decision call, then the quiet ticks up to the next, so calls stay aligned from a fresh captain.
 */
export function decisions(captain: AiCaptain, ship: Parameters<AiCaptain['orders']>[0], count: number, apply = false): Order[] {
  const orders: Order[] = [];
  for (let i = 0; i < count * DECIDE_TICKS; i++) {
    for (const order of captain.orders(ship)) {
      orders.push(order);
      if (apply) applyOrder(ship, order);
    }
  }
  return orders;
}

export function contact(number: number, changes: Partial<Track>): Track {
  return {
    createdAt: 0,
    number, key: 100 + number, status: eTrackStatus.Confirmed, sources: [eTrackSource.Radar], sourceSeen: {}, cov: { pp: 0.5, pv: 0, vv: 0 }, pos: { x: 3_000, y: 0 },
    vel: { x: 0, y: 0 }, radial: 0, errAlong: 1, errCross: 1, bearing: 0, origin: { x: 0, y: 0 },
    rangePlots: [], bearingPlots: [], lastRange: 0, lastBearing: 0, lastUpdate: 0, updates: 3, ...changes,
  };
}

export const KESTREL_IFF = { name: 'Kestrel', fleetClass: eFleetClass.Corvette, prefix: eShipTypeCode.FS, pennant: 'F11', side: eSide.Blue } as const;
