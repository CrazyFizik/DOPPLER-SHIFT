import type { Encounter } from '../sim/ship/encounter';
import type { CombatReport } from '../sim/weapons/combatReport';
import { eDisarmReason } from '../sim/weapons/enums';
import { ePowerState } from '../sim/ship/enums';

export interface CombatFeedbackEntry {
  readonly id: number;
  readonly time: number;
  readonly kind: CombatReport['kind'];
  readonly text: string;
  readonly weapon?: number;
  /** A power report's new state (ON, SCRAM, DOWN). */
  readonly power?: ePowerState;
}

const empty: readonly CombatFeedbackEntry[] = [];
const formatted = new WeakMap<readonly CombatReport[], readonly CombatFeedbackEntry[]>();
const DISARM_REASONS = {
  [eDisarmReason.Fuel]: 'fuel spent',
  [eDisarmReason.Lost]: 'target lost',
  [eDisarmReason.Unfound]: 'no target found',
} as const satisfies Readonly<Record<eDisarmReason, string>>;
/** What the log says when a power loss begins, and when it ends. */
const POWER_MESSAGES = {
  [ePowerState.On]: ['', ''],
  [ePowerState.Scram]: ['REACTOR SCRAM: the drive reactor is down. No thrust, no power until the crew restarts it.',
    'Reactor restarted: thrust and power restored.'],
  [ePowerState.Down]: ['POWER DOWN: the power plant is out. No power.', 'Power plant back on line: power restored.'],
} as const satisfies Readonly<Record<ePowerState, readonly [string, string]>>;
const serial = (number: number): string => String(number).padStart(2, '0');

function describe(report: CombatReport): string {
  switch (report.kind) {
    case 'launch': return `W${serial(report.weapon)} launched at T${serial(report.track)}.`;
    case 'hit': return `W${serial(report.weapon)} hit an enemy ship.`;
    case 'intercepted': return `W${serial(report.weapon)} was intercepted by enemy point defence.`;
    case 'miss': return `W${serial(report.weapon)} missed.`;
    case 'collateral': return `W${serial(report.weapon)} struck a non-hostile ship: ${report.ship}.`;
    case 'expired': return `W${serial(report.weapon)} disarmed: ${DISARM_REASONS[report.reason]}.`;
    case 'damage': {
      const unit = report.casualty;
      const casualty = unit ? ` ${unit.unit} ${unit.status} (${unit.section}).` : '';
      return `Incoming hit. Hull ${Math.round(report.hull)}%.${casualty}`;
    }
    case 'power': return POWER_MESSAGES[report.state === ePowerState.On ? report.from : report.state][report.state === ePowerState.On ? 1 : 0];
    case 'defence': return 'Point defence intercepted a hostile torpedo.';
    case 'lock-warning': return 'The radar warning receiver detected a lock.';
    case 'blast': return `Reactor flash on bearing ${String(Math.round((450 - report.bearing * 180 / Math.PI) % 360)).padStart(3, '0')}°: a ship has gone up.`;
    case 'launch-warning': return 'An enemy radar is illuminating us: a semi-active torpedo is homing.';
    case 'seeker-warning': return 'A torpedo seeker has locked onto us.';
  }
}

/** Oldest first; the same immutable presentation is reused between reports on this bridge. */
export function combatFeedback(encounter: Encounter, shipId: number): readonly CombatFeedbackEntry[] {
  const reports = encounter.combatReports.get(shipId);
  if (!reports) return empty;
  let rows = formatted.get(reports);
  if (!rows) {
    rows = reports.map((report) => ({
      id: report.id, time: report.time, kind: report.kind, text: describe(report),
      weapon: 'weapon' in report ? report.weapon : undefined,
      power: report.kind === 'power' ? report.state : undefined,
    }));
    formatted.set(reports, rows);
  }
  return rows;
}
