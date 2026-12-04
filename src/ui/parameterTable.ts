// The key balance parameters, read straight from the data objects they live in (blueprints and
// tuning), so the table is always what the game runs with. Read-only: change the numbers in the
// files named in each heading. Opened from SETTINGS.
import { HUNTER_TUNING } from '../sim/ai/hunter';
import { massBudget, RAIDER_BLUEPRINT, TRADER_BLUEPRINT, type ShipBlueprint } from '../sim/blueprints';
import { FLEET_PROJECTS } from '../sim/fleetBlueprints';
import { FLEET_CLASSES } from '../sim/ship/registry';
import { EW_SUITES } from '../sim/sensors/ewBlueprints';
import { RADARS } from '../sim/sensors/radarBlueprints';
import { SENSOR_TUNING } from '../sim/sensors/tuning';
import { PDS_SETS } from '../sim/weapons/pdsBlueprints';
import { TORPEDOES } from '../sim/weapons/torpedoBlueprints';
import { WEAPON_TUNING } from '../sim/weapons/tuning';
import { eFleetClass } from '../sim/ship/enums';

type Row = Record<string, unknown>;

function format(value: unknown): string {
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString('en-US') : String(+value.toPrecision(4));
  if (Array.isArray(value)) return value.map(format).join(', ');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k} ${format(v)}`).join(' · ');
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
    type: FLEET_CLASSES[bp.fleetClass].prefix, 'full-load t': massBudget(bp).wet, 'cargo t': bp.payload.cargo_t,
    tubes: bp.tubes, loadout: bp.loadout,
    radar: bp.radar.id, ew: bp.ew.id, pds: bp.pds.id,
  }]));
}

export function parameterTables(): string {
  const t = SENSOR_TUNING;
  const shipTypes = Object.fromEntries(Object.values(eFleetClass).map(type => {
    const { prefix, name, group } = FLEET_CLASSES[type];
    return [prefix, { type: name, 'pennant group': group,
      'Imperial projects': FLEET_PROJECTS.imperial[type].length, 'Royal projects': FLEET_PROJECTS.royal[type].length }];
  }));
  return [
    table('Imperial Fleet', 'data/ships.json', shipRows(Object.values(FLEET_PROJECTS.imperial).flat())),
    table('Royal Fleet', 'data/ships.json', shipRows(Object.values(FLEET_PROJECTS.royal).flat())),
    table('Other hulls', 'data/ships.json', shipRows([TRADER_BLUEPRINT, RAIDER_BLUEPRINT])),
    table('Ship types and pennant groups', 'fleet register', shipTypes),
    table('Radar sets', 'data/radars.json', RADARS),
    table('Passive radar', 'src/sim/sensors/tuning.ts', { passive: t.passive }),
    table('Tracker', 'src/sim/sensors/tuning.ts', {
      tracker: {
        bias_rel: t.tracker.bias_rel, bias_km: t.tracker.bias_km,
        biasLook_s: t.tracker.biasLook_s, biasSnrHalf: t.tracker.biasSnrHalf, confirmPlots: t.tracker.confirmPlots,
        confirmFrames: t.tracker.confirmFrames, coast_s: t.tracker.coast_s, lost_s: t.tracker.lost_s, bearingLost_s: t.tracker.bearingLost_s,
      },
    }),
    table('EW suites', 'data/ew.json', EW_SUITES),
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
  dialog.innerHTML = `<header><h2 id="parameter-title">Key parameters</h2>
    <button type="button" aria-keyshortcuts="Escape">Close <kbd>Esc</kbd></button></header>
    <p class="parameter-note">What the game runs with now. Times in game seconds (at ×60 a game minute is a real second), distances in km.</p>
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
