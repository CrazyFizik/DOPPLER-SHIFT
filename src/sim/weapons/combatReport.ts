import type { eHitSide, ePowerState, eSection, eShipLoss, eUnitStatus } from '../ship/enums';
import type { eDisarmReason } from './enums';
import type { eContactCall } from '../sensors/enums';
import type { eStandardIdentity } from '../ship/enums';

/** Each record is addressed to one bridge. A weapon number is always that bridge's own W number. */
export type CombatDetail =
  | { kind: 'launch'; weapon: number; track: number }
  | { kind: 'hit' | 'intercepted' | 'miss'; weapon: number }
  /** A round that disarmed without a burst: its Δv spent, its target lost, or no target ever found. */
  | { kind: 'expired'; weapon: number; reason: eDisarmReason }
  /** Our burst struck a ship that is not hostile to us (a neutral, an ally): named for the log. */
  | { kind: 'collateral'; weapon: number; ship: string }
  /** We were struck from this quadrant (its section took the burst); the hull is at `hull` percent. */
  | { kind: 'damage'; hull: number; side: eHitSide }
  /** One of our units changed status in a hit: each gets its own report, after the hit's. */
  | { kind: 'casualty'; unit: string; section: eSection; status: eUnitStatus }
  /** Our power changed: a SCRAM or POWER DOWN begins, or the reactor restarts and power returns. */
  | { kind: 'power'; state: ePowerState; from: ePowerState }
  /** Our air reserve fell to DAMAGE_TUNING.airLow. */
  | { kind: 'air' }
  /** We are lost, and how (damage-system.md §3). */
  | { kind: 'loss'; loss: eShipLoss }
  /** The full complement has begun a guaranteed evacuation; its deadline is in simulation seconds. */
  | { kind: 'crew-evacuation-started'; count: number; evacuationAt: number }
  /** Crew outcomes are separate from the physical loss report and any later reactor flash. */
  | { kind: 'crew-evacuated' | 'crew-dead'; count: number }
  | { kind: 'defence' }
  /** The receiver's warning starts: a LOCK, an illuminator or a seeker, on this world bearing, radians. */
  | { kind: 'lock-warning' | 'launch-warning' | 'seeker-warning'; bearing: number }
  /**
   * Our IRST saw a reactor flash: a ship went up on this world bearing, radians. `track` is the one
   * track of ours on that bearing, now KIA; absent when none or several lie in the gate.
   */
  | { kind: 'blast'; bearing: number; track?: number }
  /**
   * The CMS's contact picture changed: a new track (with its world bearing, radians), its class firm
   * (the classifier's label), its identity firm, or the track lost.
   */
  | { kind: 'contact'; call: eContactCall; track: number; bearing?: number; label?: string; identity?: eStandardIdentity };

export type CombatReport = CombatDetail & { id: number; time: number };

export const COMBAT_REPORT_LIMIT = 128;
export type BridgeReports = Map<number, readonly CombatReport[]>;

export function reportCombat(reports: BridgeReports, shipId: number, time: number, event: CombatDetail): void {
  const previous = reports.get(shipId) ?? [];
  const id = (previous.at(-1)?.id ?? 0) + 1;
  const retained = previous.slice(1 - COMBAT_REPORT_LIMIT);
  retained.push({ ...event, id, time });
  reports.set(shipId, retained);
}
