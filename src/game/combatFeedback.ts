import { IDENTITY_LABELS } from './ContactSymbol';
import type { Encounter } from '../sim/ship/encounter';
import type { CombatReport } from '../sim/weapons/reports/combatReport';
import { eDisarmReason } from '../sim/weapons/enums';
import { eContactCall } from '../sim/sensors/enums';
import { ePowerState, eShipLoss, eUnitStatus } from '../sim/ship/enums';
import { eReport } from './enums';
import { EquipmentLabels } from './EquipmentLabels';
import { bearingCall, reportLine, roundCall, trackCall, type ReportLine } from './reports';

export interface CombatFeedbackEntry extends ReportLine {
  readonly id: number;
  readonly time: number;
  readonly kind: CombatReport['kind'];
  /** Lifetime key within this ship's contact picture. Independent of the visible number. */
  readonly reference?: number;
  readonly track?: number;
  /** All identity facts in this call came from one fresh message. */
  readonly fromStatement?: true;
  readonly weapon?: number;
  /** A power report's new state (ON, SCRAM, DOWN). */
  readonly power?: ePowerState;
}

const empty: readonly CombatFeedbackEntry[] = [];
const formatted = new WeakMap<readonly CombatReport[], readonly CombatFeedbackEntry[]>();
const SAFED = {
  [eDisarmReason.Fuel]: eReport.SafedFuel,
  [eDisarmReason.Lifetime]: eReport.SafedLifetime,
} as const satisfies Readonly<Record<eDisarmReason, eReport>>;
/** A unit's new status after a hit, as its own line. */
const CASUALTY = {
  [eUnitStatus.Normal]: eReport.UnitOnline,
  [eUnitStatus.Damaged]: eReport.UnitDamaged,
  [eUnitStatus.Failure]: eReport.UnitCritical,
  [eUnitStatus.Offline]: eReport.UnitOffline,
  [eUnitStatus.Destroyed]: eReport.UnitDestroyed,
} as const satisfies Readonly<Record<eUnitStatus, eReport>>;
/** Cause of loss, preserved for the end-of-run summary. */
const LOSS = {
  [eShipLoss.Reactor]: eReport.LossReactor,
  [eShipLoss.Stern]: eReport.LossStern,
  [eShipLoss.Split]: eReport.LossSplit,
  [eShipLoss.Bow]: eReport.LossBow,
  [eShipLoss.Derelict]: eReport.LossDerelict,
} as const satisfies Readonly<Record<eShipLoss, eReport>>;
/** The log line when a power loss begins, and when it ends. */
const POWER_REPORTS = {
  [ePowerState.On]: null,
  [ePowerState.Scram]: [eReport.ReactorScram, eReport.ReactorOnline],
  [ePowerState.Down]: [eReport.PowerDown, eReport.PowerOnline],
} as const satisfies Readonly<Record<ePowerState, readonly [eReport, eReport] | null>>;

/** A contact call-out: the operator's line for a change in the contact picture. */
function contactLine(report: Extract<CombatReport, { kind: 'contact' }>): ReportLine {
  const t = trackCall(report.track);
  switch (report.call) {
    case eContactCall.New: return reportLine(eReport.NewContact, { t, brg: bearingCall(report.bearing ?? 0) });
    case eContactCall.Classified: return reportLine(eReport.ContactClassified, { t, cls: (report.label ?? '').toUpperCase() });
    case eContactCall.Identified: return reportLine(eReport.ContactIdentified, { t, id: report.identity ? IDENTITY_LABELS[report.identity] : '' });
    case eContactCall.Recovered: return reportLine(eReport.ContactRecovered, { t });
    case eContactCall.Lost: return reportLine(eReport.ContactLost, { t });
  }
}

function describe(report: CombatReport): ReportLine {
  switch (report.kind) {
    case 'launch': return reportLine(eReport.Away, { w: roundCall(report.weapon), t: trackCall(report.track) });
    case 'hit': return reportLine(eReport.Hit, { w: roundCall(report.weapon) });
    case 'intercepted': return reportLine(eReport.ShotDown, { w: roundCall(report.weapon) });
    case 'miss': return reportLine(eReport.Miss, { w: roundCall(report.weapon) });
    case 'collateral': return reportLine(eReport.CollateralHit, { w: roundCall(report.weapon), id: IDENTITY_LABELS[report.relation] });
    case 'expired': return reportLine(SAFED[report.reason], { w: roundCall(report.weapon) });
    case 'damage': return reportLine(eReport.HullHit, { side: report.side.toUpperCase(), hull: Math.round(report.hull) });
    case 'casualty': return reportLine(CASUALTY[report.status], { unit: EquipmentLabels[report.unit].Code });
    case 'power': {
      const restored = report.state === ePowerState.On;
      const pair = POWER_REPORTS[restored ? report.from : report.state] ?? POWER_REPORTS[ePowerState.Down];
      return reportLine(pair[restored ? 1 : 0]);
    }
    case 'air': return reportLine(eReport.AirLow);
    case 'loss': return reportLine(LOSS[report.loss]);
    case 'crew-evacuation-started': return reportLine(eReport.CrewEvacuationStarted, { count: report.count });
    case 'crew-evacuated': return reportLine(eReport.CrewEvacuated, { count: report.count });
    case 'crew-dead': return reportLine(eReport.CrewDead, { count: report.count });
    case 'defence': return reportLine(eReport.PdKill);
    case 'lock-warning': return reportLine(eReport.Spike, { brg: bearingCall(report.bearing) });
    case 'launch-warning': return reportLine(eReport.Vampire, { brg: bearingCall(report.bearing) });
    case 'seeker-warning': return reportLine(eReport.VampireTerminal, { brg: bearingCall(report.bearing) });
    case 'contact': return contactLine(report);
    case 'blast': return report.track === undefined
      ? reportLine(eReport.Flash, { brg: bearingCall(report.bearing) })
      : reportLine(eReport.Splash, { t: trackCall(report.track), brg: bearingCall(report.bearing) });
  }
}

/** Oldest first; the same immutable presentation is reused between reports on this bridge. */
export function combatFeedback(encounter: Encounter, shipId: number): readonly CombatFeedbackEntry[] {
  const reports = encounter.combatReports.get(shipId);
  if (!reports) return empty;
  let rows = formatted.get(reports);
  if (!rows) {
    rows = reports.map((report) => ({
      id: report.id, time: report.time, kind: report.kind, ...describe(report),
      ...(report.kind === 'contact' ? { track: report.track, reference: report.reference, fromStatement: report.fromStatement } : {}),
      weapon: 'weapon' in report ? report.weapon : undefined,
      power: report.kind === 'power' ? report.state : undefined,
    }));
    formatted.set(reports, rows);
  }
  return rows;
}
