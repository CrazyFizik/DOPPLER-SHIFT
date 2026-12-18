import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { sandboxEnvironment } from '../../src/game/sandboxScene';
import { AiCaptain, HUNTER_TUNING } from '../../src/sim/ai/hunter';
import { SIM_DT } from '../../src/sim/clock';
import { createEncounter, stepEncounter } from '../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm, type Order } from '../../src/sim/ship/spaceShip';
import type { ContactRecord } from '../../src/sim/sensors/picture/ContactRecord';
import { REFERENCE_BLUEPRINT } from './radar';
import { eShipTypeCode, eSide, eShipType } from '../../src/sim/ship/enums';
import { eTrackMode, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';

/** `reaction_s: 0`: the crew has its fire solution at once, for trials of what it fires. */
export function fixture(options: { reaction_s?: number; seed?: number } = {}) {
  const patrol = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 750 }];
  const captain = new AiCaptain(patrol, 0, options.seed ?? 1, options);
  // Loader and salvo rules are tested on a four-tube corvette, whatever the current design carries.
  const ship = createSpaceShip(2, { side: eSide.Red, hullNumber: 72, blueprint: { ...KESTREL_BLUEPRINT, tubes: 4, loadout: { sarh: 10, arm: 6 } } }, captain);
  // SARH in every tube to start, the magazine adjusted (a ship sails with the types in turn).
  for (const tube of ship.weapons.tubes) {
    if (tube.loaded === 'arm') {
      ship.weapons.stores.arm++;
      ship.weapons.stores.sarh--;
    }
    tube.load = 'sarh';
    tube.loaded = 'sarh';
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

/** A controlled observation already published to the ship's consumers. */
export function contact(number: number, changes: Partial<ContactRecord>): ContactRecord {
  const bearingOnly = changes.pos === null;
  const uncertainty = changes.uncertainty ?? (bearingOnly ? 0 : 1);
  const errCross = changes.errCross ?? 1;
  const sources = changes.sources ?? [eTrackSource.Radar];
  const publishedAt = changes.lastUpdate ?? 0;
  return {
    createdAt: 0, publishedAt, reference: number,
    mode: bearingOnly ? eTrackMode.Bearing : eTrackMode.Tracking, motionKnown: !bearingOnly,
    uncertainty, gateError: bearingOnly ? errCross : uncertainty, velocityVariance: 0,
    number, key: 100 + number, nContacts: 1, status: eTrackStatus.Confirmed, sources,
    sourceSeen: Object.fromEntries(sources.map(source => [source, publishedAt])), pos: { x: 3_000, y: 0 },
    vel: { x: 0, y: 0 }, radial: 0, errAlong: bearingOnly ? 0 : 1, errCross, bearing: 0, origin: { x: 0, y: 0 },
    lastRange: 0, lastBearing: 0, lastUpdate: 0, updates: 3, ...changes,
  };
}

export const KESTREL_IFF = { name: 'Kestrel', shipType: eShipType.Corvette, prefix: eShipTypeCode.FS, pennant: 'F11', side: eSide.Blue } as const;
