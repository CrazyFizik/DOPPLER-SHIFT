// The key balance parameters, read straight from the data objects they live in (blueprints and
// tuning), so the table is always what the game runs with. Read-only: change the numbers in the
// files named in each heading. Opened from SETTINGS.
import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import { HUNTER_TUNING } from '../sim/ai/hunter';
import { blueprintSummary, massBudget, REFERENCE_PROJECTS, SHIPS, TRADER_BLUEPRINT, type ShipBlueprint } from '../sim/blueprints';
import { FLEET_PROJECTS } from '../sim/fleetBlueprints';
import { SHIP_TYPES, rankOf } from '../sim/ship/registry';
import { EwBlueprints } from '../sim/sensors/catalog/EwBlueprints';
import { SensorSuite } from '../sim/sensors/catalog/SensorSuite';
import { RadarBlueprints } from '../sim/sensors/catalog/RadarBlueprints';
import { SensorTuning } from '../sim/sensors/SensorTuning';
import { CmeeBlueprints } from '../sim/weapons/catalog/CmeeBlueprints';
import { PDS_SETS } from '../sim/weapons/catalog/pdsBlueprints';
import { TORPEDOES, TORPEDO_SIZES } from '../sim/weapons/catalog/TorpedoCatalogue';
import { WEAPON_TUNING } from '../sim/weapons/tuning';
import { eShipType, eSide } from '../sim/ship/enums';
import { sideNames } from '../sim/factions';

type Row = Record<string, unknown>;

function format(value: unknown): string {
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString('en-US') : String(+value.toPrecision(4));
  if (Array.isArray(value)) return value.map(format).join(', ');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k} ${format(v)}`).join(' / ');
  return String(value);
}

/** One table: a row per entry, a column per field (nested objects flattened one level). */
function table(title: string, source: string, rows: Readonly<Record<string, object>>): string {
  const flat = Object.entries(rows).map(([name, row]) => {
    const out: Row = { '': name };
    for (const [key, value] of Object.entries(row as Row)) {
      if (key === 'id' || key === 'description') continue;
      if (value && typeof value === 'object' && !Array.isArray(value) && !('length' in (value as object))) {
        for (const [sub, v] of Object.entries(value as Row)) out[`${key}.${sub}`] = v;
      } else out[key] = value;
    }
    return out;
  });
  const columns = [...new Set(flat.flatMap(Object.keys))];
  let head: string;
  let body: string;
  if (columns.length > 9) {
    // Many fields: a row per field, a column per entry, so it reads without scrolling.
    head = flat.map((row) => `<th>${format(row[''])}</th>`).join('');
    head = `<th></th>${head}`;
    body = columns.slice(1).map((c) => `<tr><td>${c}</td>${flat.map((row) => `<td>${c in row ? format(row[c]) : ''}</td>`).join('')}</tr>`).join('');
  } else {
    head = columns.map((c) => `<th>${c}</th>`).join('');
    body = flat.map((row) => `<tr>${columns.map((c) => `<td>${c in row ? format(row[c]) : ''}</td>`).join('')}</tr>`).join('');
  }
  return `<section><h3>${title} <small>${source}</small></h3><div class="parameter-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></section>`;
}

function shipRows(designs: readonly ShipBlueprint[]): Record<string, Row> {
  return Object.fromEntries(designs.map(bp => [bp.id, {
    project: bp.name, type: SHIP_TYPES[bp.shipType].prefix, 'full-load t': massBudget(bp).wet, 'cargo t': bp.payload.cargo_t,
    tubes: bp.tubes, size: bp.tubeSize ? TORPEDO_SIZES[bp.tubeSize].code : '—', loadout: bp.loadout,
    radar: bp.radar.id, ew: bp.ew.id, cmee: bp.cmee.name, pds: bp.pds.id,
  }]));
}

/** Compare designs sharing a ship type, including any uncommissioned alternatives. */
class ProjectComparison
{
  public static Table(): string
  {
    const designs = [...Object.values(SHIPS), ...Object.values(REFERENCE_PROJECTS)];
    const counts = new Map<eShipType, number>();
    for (const bp of designs)
    {
      counts.set(bp.shipType, (counts.get(bp.shipType) ?? 0) + 1);
    }
    const rows: Record<string, Row> = {};
    for (const bp of designs)
    {
      if (counts.get(bp.shipType) === 1) continue;
      const mass = massBudget(bp);
      const ratings = blueprintSummary(bp);
      const engine = bp.thruster.engine;
      rows[bp.name] = {
        Status: Object.hasOwn(REFERENCE_PROJECTS, bp.id) ? 'Reference only' : 'In service',
        Type: SHIP_TYPES[bp.shipType].prefix, Rank: rankOf(mass.wet),
        'Dry mass (t)': mass.dry, 'Propellant (t)': mass.propellant, 'Full mass (t)': mass.wet,
        Drive: engine.id, 'Drive mass (t)': engine.mass_t, 'Thrust (kN)': engine.thrust_kN,
        'Exhaust speed (km/s)': engine.exhaustVelocity_kms,
        'Full-load acceleration (m/s²)': ratings.accelFull_ms2, 'Ideal Δv (km/s)': ratings.deltaV_kms,
        'Full burn (s)': ratings.fullBurnTime_s,
      };
    }
    return Object.keys(rows).length ? table('Design comparison', 'data/ships.json', rows) : '';
  }
}

export function parameterTables(): string {
  const t = SensorTuning;
  const shipTypes = Object.fromEntries(Object.values(eShipType).map(type => {
    const { prefix, name, group } = SHIP_TYPES[type];
    return [prefix, { type: name, 'pennant group': group,
      [`${sideNames(eSide.Blue).adjective} projects`]: FLEET_PROJECTS.martianRepublic[type].length,
      [`${sideNames(eSide.Red).adjective} projects`]: FLEET_PROJECTS.solarEmpire[type].length }];
  }));
  return [
    table(`${sideNames(eSide.Blue).adjective} fleet`, 'data/ships.json', shipRows(Object.values(FLEET_PROJECTS.martianRepublic).flat())),
    table(`${sideNames(eSide.Red).adjective} fleet`, 'data/ships.json', shipRows(Object.values(FLEET_PROJECTS.solarEmpire).flat())),
    table('Civilian traffic', 'data/ships.json', shipRows([TRADER_BLUEPRINT])),
    ProjectComparison.Table(),
    table('Ship types and pennant groups', 'fleet register', shipTypes),
    table('Radar sets', 'data/radars.json', RadarBlueprints.Search),
    table('Passive radar', 'src/sim/sensors/SensorTuning.ts', { passive: t.passive }),
    table('Contact equipment', 'data/sensors.json', SensorSuite.Models),
    table('Contact memory', 'src/sim/sensors/units/CmsTuning.ts', {
      contact: {
        lost_s: CmsTuning.Lost_s, bearingLost_s: CmsTuning.BearingLost_s, retention_s: CmsTuning.Retention_s,
        'ID show (%)': t.classifier.show * 100,
        'ID firm (%)': t.classifier.firm * 100,
      },
    }),
    table('EW suites', 'data/ew.json', EwBlueprints),
    table('Countermeasure ejectors', 'data/cmee.json', CmeeBlueprints),
    table('Torpedo sizes', 'data/torpedoSizes.json + data/ships.json', Object.fromEntries(
      Object.entries(TORPEDO_SIZES).map(([key, size]) => {
        const cost = Number(key);
        const fitted = Object.values(SHIPS).some(ship => ship.tubeSize === cost);
        return [size.code, {
          'Layout units': cost, 'Linear scale': size.linearScale, 'Full mass (kg)': size.fullMass_kg,
          'Fleet status': fitted ? 'In service' : 'Reserve',
        }];
      }),
    )),
    table('Torpedoes', 'data/torpedoes.json', TORPEDOES),
    table('Point defence', 'data/pds.json', PDS_SETS),
    table('Tubes and guidance', 'src/sim/weapons/tuning.ts', { tubes: WEAPON_TUNING.tubes, guidance: WEAPON_TUNING.guidance }),
    table('AI captain', 'src/sim/ai/hunter.ts', { hunter: HUNTER_TUNING }),
  ].join('');
}

/** The PARAMETERS dialog. */
export function createParameterDialog(): HTMLDialogElement {
  const dialog = document.createElement('dialog');
  dialog.id = 'parameter-dialog';
  dialog.className = 'flight-picker parameter-dialog';
  dialog.setAttribute('aria-labelledby', 'parameter-title');
  dialog.innerHTML = `<header><h2 id="parameter-title">KEY PARAMETERS</h2>
    <button type="button" aria-keyshortcuts="Escape">CLOSE <kbd>ESC</kbd></button></header>
    <p class="parameter-note">Reference designs stay outside the scenario. Times in game seconds (at ×60 a game minute is a real second), distances in km.</p>
    <div class="parameter-body"></div>`;
  dialog.querySelector('button')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  const body = dialog.querySelector<HTMLElement>('.parameter-body')!;
  const open = dialog.showModal.bind(dialog);
  dialog.showModal = () => {
    body.innerHTML = parameterTables();
    open();
  };
  document.body.append(dialog);
  return dialog;
}
