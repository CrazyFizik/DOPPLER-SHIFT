import type { SpaceShip } from '../ship/spaceShip';
import type { PowerState } from '../ship/units';

export type DisarmReason = 'fuel' | 'lost' | 'unfound';

/** Each record is addressed to one bridge. A weapon number is always that bridge's own W number. */
export type CombatDetail =
  | { kind: 'launch'; weapon: number; track: number }
  | { kind: 'hit' | 'intercepted' | 'miss'; weapon: number }
  /** A round that disarmed without a burst: its Δv spent, its target lost, or no target ever found. */
  | { kind: 'expired'; weapon: number; reason: DisarmReason }
  /** Our burst struck a ship that is not hostile to us (a neutral, an ally): named for the log. */
  | { kind: 'collateral'; weapon: number; ship: string }
  | { kind: 'damage'; hull: number; casualty: Readonly<NonNullable<SpaceShip['lastHit']>> | null }
  /** Our power changed: a SCRAM or POWER DOWN begins, or the reactor restarts and power returns. */
  | { kind: 'power'; state: PowerState; from: PowerState }
  | { kind: 'defence' | 'lock-warning' | 'launch-warning' | 'seeker-warning' }
  /** Our IRST saw a reactor flash: a ship went up on this world bearing, radians. */
  | { kind: 'blast'; bearing: number };

export type CombatReport = CombatDetail & { id: number; time: number };

export const COMBAT_REPORT_LIMIT = 64;
export type BridgeReports = Map<number, readonly CombatReport[]>;

export function reportCombat(reports: BridgeReports, shipId: number, time: number, event: CombatDetail): void {
  const previous = reports.get(shipId) ?? [];
  const id = (previous.at(-1)?.id ?? 0) + 1;
  const retained = previous.slice(1 - COMBAT_REPORT_LIMIT);
  retained.push({ ...event, id, time });
  reports.set(shipId, retained);
}
