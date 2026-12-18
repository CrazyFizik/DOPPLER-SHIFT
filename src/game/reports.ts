// The bridge's report book: every line the log and the radio print, by key, from
// data/reports.json. Reports are terse, as a crew calls them out (brevity codes from air and
// naval practice): `SPIKE 309`, `REACTOR SCRAM`, `W02 HIT`. The book holds the words and the
// level; the code that reports an event only picks the key and fills the placeholders.
import book from '../../data/reports.json';
import { checkOneOf, checkShape, dataError } from '../sim/data';
import { eReport, eReportLevel } from './enums';

/** The placeholders each report may use; the text may leave any of them out. */
const PARAMS = {
  [eReport.Spike]: ['brg'],
  [eReport.Vampire]: ['brg'],
  [eReport.VampireTerminal]: ['brg'],
  [eReport.Flash]: ['brg'],
  [eReport.Splash]: ['t', 'brg'],
  [eReport.NewContact]: ['t', 'brg'],
  [eReport.ContactClassified]: ['t', 'cls'],
  [eReport.ContactIdentified]: ['t', 'id'],
  [eReport.ContactLost]: ['t'],
  [eReport.ContactRecovered]: ['t'],
  [eReport.HullHit]: ['side', 'hull'],
  [eReport.UnitCritical]: ['unit'],
  [eReport.UnitDamaged]: ['unit'],
  [eReport.UnitOffline]: ['unit'],
  [eReport.UnitDestroyed]: ['unit'],
  [eReport.UnitOnline]: ['unit'],
  [eReport.ReactorScram]: [],
  [eReport.ReactorOnline]: [],
  [eReport.PowerDown]: [],
  [eReport.PowerOnline]: [],
  [eReport.AirLow]: [],
  [eReport.LossReactor]: [],
  [eReport.LossStern]: [],
  [eReport.LossSplit]: [],
  [eReport.LossBow]: [],
  [eReport.LossDerelict]: [],
  [eReport.CrewEvacuationStarted]: ['count'],
  [eReport.CrewEvacuated]: ['count'],
  [eReport.CrewDead]: ['count'],
  [eReport.PdKill]: [],
  [eReport.Away]: ['w', 't'],
  [eReport.Hit]: ['w'],
  [eReport.Miss]: ['w'],
  [eReport.ShotDown]: ['w'],
  [eReport.SafedFuel]: ['w'],
  [eReport.SafedLost]: ['w'],
  [eReport.SafedNoTarget]: ['w'],
  [eReport.NeutralHit]: ['w'],
  [eReport.OnStation]: ['ship'],
  [eReport.AlongsideBase]: [],
  [eReport.NewOrders]: ['count'],
  [eReport.TaskComplete]: ['task'],
  [eReport.TaskFailed]: ['task'],
  [eReport.Identified]: ['who'],
  [eReport.CivilianLost]: ['fine'],
  [eReport.Fined]: ['fine', 'w'],
  [eReport.EnemyInbound]: ['group', 'pos'],
  [eReport.Sos]: ['ship', 'pos'],
  [eReport.ComeAlongside]: [],
  [eReport.TenderSent]: ['service', 'min', 'pos'],
  [eReport.TenderAtRv]: ['service', 'pos'],
  [eReport.SupplyComplete]: [],
  [eReport.RepairComplete]: [],
  [eReport.TugBusy]: [],
  [eReport.TugUnavailable]: [],
  [eReport.TugSent]: ['min'],
  [eReport.TugLost]: [],
  [eReport.TugAlongsideRepair]: ['min'],
  [eReport.TugAlongside]: [],
  [eReport.TugRepairComplete]: [],
  [eReport.ShipLost]: ['ship'],
  [eReport.NetContact]: ['who', 'pos'],
  [eReport.NetLost]: ['who', 'pos'],
  [eReport.NetComplete]: ['who', 'pos'],
  [eReport.NetDamage]: ['who', 'hull'],
  [eReport.NetWinchester]: ['who'],
  [eReport.NetReady]: ['who', 'pos'],
  [eReport.FleetOrder]: ['to', 'order'],
  [eReport.FleetRoger]: ['to'],
  [eReport.CeresDispatch]: ['desk', 'call'],
} as const satisfies Record<eReport, readonly string[]>;

export type ReportParams<K extends eReport> = Readonly<Record<(typeof PARAMS)[K][number], string | number>>;

interface Entry { readonly level: eReportLevel; readonly text: string; readonly compact?: string }

const FILE = 'reports.json';
const PLACEHOLDER = /\{(\w+)\}/g;

function load(raw: Readonly<Record<string, unknown>>): Readonly<Record<eReport, Entry>> {
  checkShape(FILE, raw, { level: '', text: '', compact: '' }, ['compact']);
  const keys = Object.values(eReport);
  for (const key of Object.keys(raw)) checkOneOf(FILE, key, key, keys);
  const entries = {} as Record<eReport, Entry>;
  for (const key of keys) {
    const entry = raw[key] as Entry | undefined;
    if (!entry) dataError(FILE, key, 'missing');
    const level = checkOneOf(FILE, `${key}.level`, entry.level, Object.values(eReportLevel));
    const allowed: readonly string[] = PARAMS[key];
    for (const field of ['text', 'compact'] as const) {
      for (const [, name] of entry[field]?.matchAll(PLACEHOLDER) ?? []) {
        if (!allowed.includes(name)) dataError(FILE, `${key}.${field}`, `{${name}} is not one of ${allowed.map(p => `{${p}}`).join(', ') || 'no placeholders'}`);
      }
    }
    entries[key] = Object.freeze({ level, text: entry.text, compact: entry.compact });
  }
  return Object.freeze(entries);
}

const REPORTS = load(book);

/** One printed report: its key, its level and its words. */
export interface ReportLine extends Entry {
  readonly report: eReport;
}

/** The report's line with its placeholders filled. */
export function reportLine<K extends eReport>(report: K, ...[params]: (typeof PARAMS)[K] extends readonly [] ? [] : [ReportParams<K>]): ReportLine {
  const entry = REPORTS[report];
  const values = (params ?? {}) as Readonly<Record<string, string | number>>;
  const format = (template: string) => template.replace(PLACEHOLDER, (_, name: string) => String(values[name]));
  return { report, level: entry.level, text: format(entry.text), ...(entry.compact ? { compact: format(entry.compact) } : {}) };
}

// ── Formats shared by the callers ─────────────────────────────────────────────────────────────

/** A world bearing (radians, counter-clockwise from +x) as a three-digit true bearing: `309`. */
export function bearingCall(bearing: number): string {
  return String(Math.round(((450 - bearing * 180 / Math.PI) % 360 + 360) % 360) % 360).padStart(3, '0');
}

/** Our round's number on this bridge: `W02`. */
export const roundCall = (weapon: number): string => `W${String(weapon).padStart(2, '0')}`;

/** A track number: `T03`. */
export const trackCall = (track: number): string => `T${String(track).padStart(2, '0')}`;
