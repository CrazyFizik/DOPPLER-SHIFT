import { maxKmPerPx, MIN_KM_PER_PX, type Camera } from '../render/camera';
import { formatPlotDistance, gridSpacingKm } from '../render/plot';
import { WARP_LEVELS, type Warp } from '../sim/clock';
import { RCS_CHANNEL_SHARE } from '../sim/flight/vernier/dynamics';
import { angleOf, length, sub, toBearingDeg, type Vec2 } from '../sim/vec';

import { identityLabel, trackRelation } from '../sim/ship/registry';
import type { ShipView } from '../sim/ship/view';
import { CONTACT_COLORS } from '../render/tracks';
import { CHANNEL_NAMES } from '../sim/sensors/radar';
import { KESTREL_BLUEPRINT } from '../sim/blueprints';
import { TORPEDO_TYPES, TORPEDOES, type TorpedoType } from '../sim/weapons/torpedoBlueprints';
import { bindButtons } from './bindButtons';
import { createNavContactCard, navContactDetails } from './navContactCard';
import { hasRadialEstimate, inspectableTrack, weaponControls, type ContactSelection } from '../game/contactSelection';
import { warningText } from '../game/bridgeWarnings';
import { receiverWarningColor } from '../render/receiverWarning';
import { eOrderStatus } from '../sim/flight/enums';
import { eTrackMode, eEmitterKind, eTrackStatus, eAssessment } from '../sim/sensors/enums';
import { eGuidanceLaw } from '../sim/weapons/enums';
import { eRelation, ePowerState } from '../sim/ship/enums';

/** Engineering and route readouts for the selected flight. */
export interface HudModel {
  /** Current mass in tonnes. */
  mass: number;
  dv: number;
  dvFull: number;
  order: string;
  routeFuel: string;
  routeFuelWarning: boolean;
  /** Magnitude of the velocity change per second over the last physics tick, km/s². */
  accel: number;
  /** Available acceleration from the main engine alone, km/s². */
  mainAccelMax: number;
  /**
   * TV: the velocity the autopilot is taking the ship to, km/s; null while coasting or not yet known.
   * `open`: it lies beyond the preview, so the speed is a bound (at least when speeding up).
   */
  targetVelocity: { velocity: Vec2; speedingUp: boolean; open: boolean } | null;
  /** Main drive jet power F·Ve/2 now and at full thrust, GW. */
  power: number;
  powerMax: number;
  /** Delivered RCS outputs as fractions of rated force and torque. */
  verniers?: {
    translation: number;
    torque: number;
  };
  course: boolean;
  /** The plot tool in use (PLOT or COURSE), if any. */
  tool?: 'plot' | 'course' | null;
  /** Guide lines to the task marks and the base are drawn (MARKS [O]). */
  guides?: boolean;
  /** The developer truth overlay is on (TRUTH [Y]); undefined hides the button outside dev. */
  truth?: boolean;
  selected: ContactSelection;
}

export interface Hud {
  update(w: ShipView, warp: Warp, camera: Camera, model: HudModel): void;
}

const pad3 = (n: number): string => String(Math.round(n) % 360).padStart(3, '0');
const statusLabel: Record<eOrderStatus, string> = {
  [eOrderStatus.Active]: 'ACTIVE', [eOrderStatus.Done]: 'DONE', [eOrderStatus.NoPropellant]: 'NO PROPELLANT',
  [eOrderStatus.InsufficientDeltaV]: 'INSUFFICIENT ΔV', [eOrderStatus.Unverified]: 'PLAN UNVERIFIED',
};

function clockText(seconds: number): string {
  const s = Math.floor(seconds);
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function turnRateText(radiansPerSecond: number): string {
  const speed = (Math.abs(radiansPerSecond) * 180 / Math.PI).toFixed(2);
  if (speed === '0.00') return '0.00 °/s';
  return `${speed} °/s ${radiansPerSecond < 0 ? 'CW' : 'CCW'}`;
}

const STATUS_MARK = { [eTrackStatus.Tentative]: '?', [eTrackStatus.Confirmed]: ' ', [eTrackStatus.Coasting]: '~', [eTrackStatus.Lost]: '×' } as const satisfies Record<eTrackStatus, string>;
const kmNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

interface ContactRow {
  selection: NonNullable<ContactSelection>;
  cells: string[];
  color: string;
  range: number;
  identification: string;
  /** What holds the contact (TrackView.mode): a virtual one (DR, DATUM) is drawn dimmed. */
  mode?: string;
}

const relationMarks = { [eRelation.Friendly]: '○', [eRelation.Neutral]: '△', [eRelation.Hostile]: '◇', [eRelation.Unknown]: '' } as const satisfies Record<eRelation, string>;

/** Sensor tracks and own datalinks share the range-sorted list. */
export function contactRows(w: ShipView, station: 'navigation' | 'weapon' = 'weapon'): ContactRow[] {
  const rows = w.tracks.filter(inspectableTrack).map((track) => {
    let bearing = track.bearing;
    let range = Infinity;
    if (track.pos) {
      const offset = sub(track.pos, w.own.pos);
      bearing = angleOf(offset);
      range = length(offset);
    }
    return { track, bearing, range };
  });
  const contacts: ContactRow[] = rows.map(({ track, bearing, range }) => {
    // The mark after the number: ? first plot, ~ bearings only (PSV), ° virtual (DR, DATUM), × lost.
    const mark = track.mode === eTrackMode.Passive ? '~' : track.mode === eTrackMode.DeadReckoning || track.mode === eTrackMode.Datum ? '°' : STATUS_MARK[track.status];
    const number = `T${String(track.number).padStart(2, '0')}${mark}`;
    const brg = String(Math.round(toBearingDeg(bearing)) % 360).padStart(3, '0') + '°';
    const rng = track.mode === eTrackMode.Datum ? 'DATUM' : Number.isFinite(range) ? kmNumber.format(range) : '—';
    const radial = hasRadialEstimate(track) ? `${track.radialEstimated ? '~' : ''}${track.radial >= 0 ? '+' : '−'}${Math.abs(track.radial).toFixed(2)}` : '—';
    const lastPennant = track.lastIff && `${track.lastIff.pennant}*`;
    const identity = track.iff?.pennant ?? lastPennant ?? track.broadcastRole ?? (track.iff === undefined ? '—' : 'UNK');
    const relation = trackRelation(w.identity.side, track);
    const evidence = track.iff ? 'Current IFF' : track.lastIff ? 'Last IFF, no current reply'
      : track.declaredSide ? 'Launch declaration' : 'No IFF identification';
    let sources = track.sources.join('');
    if (track.emitter === eEmitterKind.Jammer) sources += '·J';
    const id = relationMarks[relation] + identity;
    return { selection: { kind: 'track', number: track.number }, range, color: CONTACT_COLORS[relation], mode: track.mode,
      identification: `${evidence} · ${identity} · ${relation}`, cells: station === 'navigation'
        ? [number, id, track.mode === eTrackMode.Datum ? 'DATUM' : Number.isFinite(range) ? `${rng} km` : '—'] : [number, sources, brg, rng, radial, id] };
  });
  for (const torpedo of w.torpedoes) {
    const offset = sub(torpedo.pos, w.own.pos);
    const range = length(offset);
    const velocity = sub(torpedo.vel, w.own.vel);
    const radial = range > 0 ? (offset.x * velocity.x + offset.y * velocity.y) / range : 0;
    const number = `W${String(torpedo.launchNumber).padStart(2, '0')}`;
    const rng = kmNumber.format(range);
    contacts.push({ selection: { kind: 'ownTorpedo', number: torpedo.launchNumber }, range, color: CONTACT_COLORS.ownTorpedo, identification: 'Own torpedo',
      cells: station === 'navigation' ? [number, 'OWN', `${rng} km`]
        : [number, 'LINK', `${pad3(toBearingDeg(angleOf(offset)))}°`, rng, `${radial < 0 ? '−' : '+'}${Math.abs(radial).toFixed(2)}`, 'OWN'] });
  }
  return contacts.sort((a, b) => a.range - b.range);
}

const STATUS_NAME = { [eTrackStatus.Tentative]: 'TENTATIVE', [eTrackStatus.Confirmed]: 'TRACKING', [eTrackStatus.Coasting]: 'COASTING', [eTrackStatus.Lost]: 'LOST' } as const satisfies Record<eTrackStatus, string>;

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

function dataRow(label: string, value: string, title = '', extended = false): string {
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  return `<div class="row${extended ? ' extended-detail' : ''}" title="${escape(title)}"><span>${escape(label)}</span><span>${escape(value)}</span></div>`;
}

/**
 * The selected contact, as the target data of an ARPA: identity, bearing and range, course and
 * speed once the track has matured, and the closest point of approach (CPA) and its time (TCPA)
 * from the relative motion. Local strings only.
 */
function targetBlock(w: ShipView, selected: ContactSelection): string {
  if (selected?.kind === 'ownTorpedo') {
    const weapon = w.torpedoes.find(t => t.launchNumber === selected.number);
    if (weapon) {
      const offset = sub(weapon.pos, w.own.pos);
      return [
        dataRow('CONTACT', `OWN TORPEDO W${String(weapon.launchNumber).padStart(2, '0')}`),
        dataRow('SOURCE', 'DATALINK', '', true),
        dataRow('FLIGHT TIME', clock(weapon.flightTime), '', true),
        dataRow('PHASE', weapon.seekerOn ? `TERMINAL · ${(weapon.mode ?? 'searching').toUpperCase()} · ${weapon.law === eGuidanceLaw.Pursuit ? 'PP' : 'PN'}` : 'MIDCOURSE · PN'),
        dataRow('FUSE', weapon.armed ? 'ARMED' : 'SAFE'),
        dataRow('ASSIGNED TRACK', `T${String(weapon.targetTrack).padStart(2, '0')}${weapon.trackAvailable ? '' : ' · LOST'}`),
        dataRow('BRG / RNG', `${pad3(toBearingDeg(angleOf(offset)))}° / ${kmNumber.format(length(offset))} km`),
        dataRow('SPEED', `${length(weapon.vel).toFixed(2)} km/s`, '', true),
      ].join('');
    }
  }
  const track = selected?.kind === 'track' ? w.tracks.find(t => t.number === selected.number) : undefined;
  if (!track) return '<div class="contact empty">Select a contact</div>';
  const rows: string[] = [];
  const number = `T${String(track.number).padStart(2, '0')}`;
  rows.push(dataRow('TRACK', `${number} · ${STATUS_NAME[track.status]}`));
  // Both stations show the same evidence ladder and mark remembered claims as old.
  for (const field of navContactDetails(w, selected)?.fields ?? []) {
    if (field.label === 'NAME' || field.label === 'CLS' || field.label === 'ID') {
      rows.push(dataRow(field.label, field.value + (field.stale ? ' (LAST)' : '')));
    }
  }
  let sources = track.sources.join(' ');
  if (track.emitter) sources += ` · ${track.emitter.toUpperCase()}`;
  if (track.broadcastRole) sources += ` · ${track.broadcastRole}`;
  rows.push(dataRow('SOURCES', sources, 'R radar, P passive radar, E ESM, I infrared', true));
  let iff = 'NOT ASKED';
  if (track.iff === null) iff = 'NO REPLY';
  else if (track.iff) iff = `${track.iff.prefix} ${track.iff.pennant} · ${track.iff.side.toUpperCase()}`;
  rows.push(dataRow('IFF', iff));
  if (!track.iff && track.lastIff) rows.push(dataRow('LAST IFF', `${track.lastIff.pennant} · ${track.lastIff.side.toUpperCase()}`));
  if (track.declaredSide) rows.push(dataRow('LAUNCH DECLARATION', track.declaredSide.toUpperCase()));
  const relation = trackRelation(w.identity.side, track);
  if (relation !== eRelation.Unknown) rows.push(dataRow('AFFILIATION', relation.toUpperCase(), '', true));
  rows.push(dataRow('LAST SEEN', `${clock(track.age)} ago`, '', true));
  for (const clue of track.clues ?? []) rows.push(dataRow('EVIDENCE', clue, '', true));
  if (hasRadialEstimate(track)) {
    rows.push(dataRow(track.radialEstimated ? 'Vr EST' : 'Vr', `${track.radial >= 0 ? '+' : '−'}${Math.abs(track.radial).toFixed(2)} km/s ${track.radial < 0 ? 'CLOSING' : 'OPENING'}`,
      track.radialEstimated ? 'Estimated from tracked motion, not a direct receiver Doppler measurement.' : 'Measured receiver Doppler.'));
  }
  if (!track.pos) {
    rows.push(dataRow('BEARING', `${String(Math.round(toBearingDeg(track.bearing)) % 360).padStart(3, '0')}° · NO RANGE`));
    return rows.join('');
  }
  const offset = sub(track.pos, w.own.pos);
  const brg = String(Math.round(toBearingDeg(angleOf(offset))) % 360).padStart(3, '0');
  rows.push(dataRow('BRG / RNG', `${brg}° / ${kmNumber.format(length(offset))} km`));
  rows.push(dataRow('ERROR', `± ${kmNumber.format(track.uncertainty)} km`, 'One-sigma position uncertainty, growing while the track coasts', true));
  if (!track.mature) {
    const acquiring = track.mode === eTrackMode.Acquiring;
    rows.push(dataRow('COURSE', acquiring ? 'ACQUIRING…' : 'SOLVING…', acquiring
      ? 'ACQ: the echo must hold steady in the gates before the CMS tracks it'
      : 'TRK: course and speed show once the velocity error is under a third of the speed', true));
    return rows.join('');
  }
  const speed = length(track.vel);
  rows.push(dataRow('COURSE', `${String(Math.round(toBearingDeg(angleOf(track.vel))) % 360).padStart(3, '0')}° · ${speed.toFixed(2)} km/s`, '', true));
  const relative = sub(track.vel, w.own.vel);
  const rate = relative.x * relative.x + relative.y * relative.y;
  const tcpa = rate > 0 ? -(offset.x * relative.x + offset.y * relative.y) / rate : 0;
  if (tcpa > 0) {
    const cpa = length({ x: offset.x + relative.x * tcpa, y: offset.y + relative.y * tcpa });
    rows.push(dataRow('CPA / TCPA', `${kmNumber.format(cpa)} km / ${clock(tcpa)}`, 'Closest point of approach and the time to it, if neither ship manoeuvres', true));
  } else {
    rows.push(dataRow('CPA / TCPA', 'OPENING', '', true));
  }
  return rows.join('');
}

/** All button captions and descriptions are local interface strings. */
function button(key: string, label: string, description: string, attrs = ''): string {
  let face = key === '-' ? '−' : key.toUpperCase();
  let shortcuts = key === '+' ? 'Plus =' : key.toUpperCase();
  if (key === 'space') {
    face = 'SPACE';
    shortcuts = 'Space';
  }
  const content = label ? `${label} <kbd aria-hidden="true">${face}</kbd>` : face;
  const accessibleName = label ? '' : `aria-label="${description}"`;
  return `<button type="button" data-key="${key}" aria-keyshortcuts="${shortcuts}"
    ${accessibleName} title="${description}" ${attrs}>${content}</button>`;
}

function setText(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

function setPressed(button: HTMLElement, pressed: boolean | 'mixed'): void {
  if (button.getAttribute('aria-pressed') !== String(pressed)) button.setAttribute('aria-pressed', String(pressed));
}

/**
 * Four lamp colours for every key and indicator: grey when unavailable (disabled), green when on
 * or ready (pressed), yellow while busy (reloading, waiting for a lock, one radar of two) and red
 * when its system has failed. Busy and failed are set here; null leaves the other two.
 */
type Lamp = 'busy' | 'fail' | null;
function setLamp(button: HTMLElement, lamp: Lamp): void {
  if ((button.dataset.lamp ?? null) === lamp) return;
  if (lamp) button.dataset.lamp = lamp;
  else delete button.dataset.lamp;
}

/** One weapons panel: NAV's WEAPON CONTROL (a grid of tube keys) or WPN's WEAPONS (a row per tube with its loader). */
interface WeaponPanel {
  tubes: HTMLElement;
  /** WPN: one row per tube, the tube key and its loader selector side by side. */
  rows: boolean;
  /** NAV only: WPN's loader selectors show what is left of each type. */
  magazine: HTMLElement | null;
  pds: HTMLElement;
  fire: HTMLButtonElement;
  salvoQty: HTMLElement;
  state: HTMLElement;
}

function weaponPanel(section: HTMLElement): WeaponPanel {
  const part = <T extends HTMLElement>(role: string) => section.querySelector<T>(`[data-role="${role}"]`)!;
  const tubes = part('tubes');
  return {
    tubes, rows: tubes.classList.contains('tube-rows'), magazine: section.querySelector<HTMLElement>('[data-role="magazine"]'),
    pds: part('pds'), fire: part<HTMLButtonElement>('fire'), salvoQty: part('salvo-qty'), state: part('state'),
  };
}

/** The tube key (and on WPN its loader selector) for tube `i`, created on first use. */
function tubeControls(panel: WeaponPanel, i: number): { key: HTMLButtonElement; loader: HTMLSelectElement | null } {
  if (panel.tubes.childElementCount <= i) {
    const key = document.createElement('button');
    key.type = 'button';
    key.className = 'tube-key';
    // Tube keys answer the digit keys: 1 fires tube 1, and so on.
    key.dataset.key = String(i + 1);
    key.title = `Fire tube ${i + 1} at the selected contact. Key: ${i + 1}`;
    key.append(document.createElement('span'), document.createElement('b'));
    key.addEventListener('click', () => document.dispatchEvent(new CustomEvent('tube-fire', { detail: i })));
    if (!panel.rows) {
      panel.tubes.append(key);
    } else {
      const select = document.createElement('select');
      select.className = 'loader-select';
      select.setAttribute('aria-label', `Tube ${i + 1} loader`);
      for (const option of TORPEDO_TYPES) select.append(new Option(TORPEDOES[option].code, option));
      select.addEventListener('change', () => document.dispatchEvent(new CustomEvent('tube-load', { detail: { tube: i, type: select.value } })));
      const row = document.createElement('div');
      row.className = 'tube-row';
      row.append(key, select);
      panel.tubes.append(row);
    }
  }
  const item = panel.tubes.children[i] as HTMLElement;
  return panel.rows
    ? { key: item.querySelector('button')!, loader: item.querySelector('select') }
    : { key: item as HTMLButtonElement, loader: null };
}

function renderWeaponPanel(panel: WeaponPanel, w: ShipView, availability: ReturnType<typeof weaponControls>): void {
  const weapons = w.weapons;
  const bayOffline = weapons.bayEffectiveness <= 0 || weapons.destroyed;
  for (const [i, remaining] of weapons.tubeReadyIn.entries()) {
    const { key, loader } = tubeControls(panel, i);
    const load = weapons.tubeLoads[i];
    const loaderType = weapons.tubeLoaders[i];
    let state: 'ready' | 'loading' | 'empty' | 'offline' = 'ready';
    if (bayOffline) state = 'offline';
    else if (!load) state = weapons.stores[loaderType] > 0 ? 'loading' : 'empty';
    else if (remaining > 0) state = 'loading';
    // The same rule as SALVO: a key is lit only when pressing it can fire. With a target selected a
    // ready tube is green and a loading one yellow; without one, or empty, the key is grey.
    key.disabled = !availability.tubeEngages[i] || state === 'empty';
    // A round with no channel to the selected contact: the key is lit yellow and will not fire.
    const noChannel = availability.tubeNoChannel[i] && state !== 'empty' && state !== 'offline';
    setPressed(key, state === 'ready' && !key.disabled);
    setLamp(key, noChannel ? 'busy' : key.disabled ? null : state === 'offline' ? 'fail' : state === 'loading' ? 'busy' : null);
    const code = TORPEDOES[load ?? loaderType].code;
    // The WEAPONS rows show the type in the loader beside the key: the key needs only its number.
    setText(key.firstElementChild as HTMLElement, panel.rows ? `TUBE ${i + 1}` : `${i + 1} ${code}`);
    let status = 'RDY';
    if (state === 'loading') status = remaining > 0 ? clock(Math.ceil(remaining)) : 'LOAD';
    else if (state === 'empty') status = 'EMPTY';
    else if (state === 'offline') status = 'OFF';
    if (noChannel) status = 'NO CH';
    setText(key.lastElementChild as HTMLElement, status);
    key.title = `Tube ${i + 1}: ${load ? TORPEDOES[load].code + ' ' : ''}${state}`
      + (noChannel ? '. Its round has no channel to the selected contact (an ESM bearing needs ARM).'
        : state === 'ready' ? (availability.tubeFires[i] ? '. Fire this tube at the selected track.' : '. It cannot engage the selected contact.') : '');
    // WPN: the tube's loader, a selector of the type it feeds, with what is left of each.
    if (loader) {
      loader.disabled = bayOffline;
      if (loader.value !== loaderType && document.activeElement !== loader) loader.value = loaderType;
      for (const option of loader.options) {
        const text = `${TORPEDOES[option.value as TorpedoType].code} ${weapons.stores[option.value as TorpedoType]}`;
        if (option.text !== text) option.text = text;
      }
      loader.dataset.changing = String(load !== null && load !== loaderType);
      loader.title = `Tube ${i + 1} loader: ${TORPEDOES[loaderType].name}. A different type in the tube goes back to the magazine and the tube reloads.`;
    }
  }
  while (panel.tubes.childElementCount > weapons.tubeReadyIn.length) panel.tubes.lastElementChild!.remove();
  if (panel.magazine) setText(panel.magazine, TORPEDO_TYPES.map((type) => `${TORPEDOES[type].code} ${weapons.stores[type]}`).join(' · '));
  const pds = weapons.pds;
  let pdsState = 'AUTO';
  if (weapons.destroyed || pds.effectiveness <= 0) pdsState = 'OFFLINE';
  else if (pds.loaded_s + pds.reserve_s <= 0) pdsState = 'EMPTY';
  else if (pds.ready === 0) pdsState = 'RELOAD';
  setText(panel.pds, `${pdsState} · ${pds.ready}/${pds.mounts} · ${Math.ceil(pds.loaded_s)}+${Math.ceil(pds.reserve_s)} s`);
  setText(panel.salvoQty, `${availability.salvoAllowed ? availability.readyForTarget : weapons.tubesReady} RDY`);
  const fire = panel.fire;
  fire.disabled = !availability.salvoAllowed;
  // SALVO is lit green when a launch is possible, yellow while every tube reloads or a salvo fires, red when the bay is out.
  setPressed(fire, availability.salvoAllowed && !weapons.salvo);
  setLamp(fire, bayOffline ? 'fail' : weapons.salvo || (availability.salvoAllowed && availability.readyForTarget === 0) ? 'busy' : null);
  fire.title = availability.salvoAllowed ? 'Fire every ready tube at the selected track, one after another.' : availability.fireReason;
  // Engagement eligibility includes passive seekers; it does not claim a fire-control lock.
  const lock = availability.tubeEngages.some(Boolean);
  setText(panel.state, lock ? 'TARGET READY' : 'NO TARGET');
  panel.state.dataset.lock = lock ? 'on' : 'off';
  panel.state.title = lock ? 'A tube can engage the selected contact' : availability.fireReason;
}

export function createHud(
  top: HTMLElement, plotTools: HTMLElement, panel: HTMLElement, commands: ReadonlyMap<string, () => void>,
  setWarp: (level: Warp) => void,
  selectContact: (contact: NonNullable<ContactSelection>) => void = () => {},
): Hud {
  top.innerHTML = `
    <div class="flight-status">
      <div class="flight-id">
        <span class="callsign-slot"><span class="callsign" id="hud-callsign"></span><span id="hud-hit" role="status" hidden></span></span>
        <span id="hud-time"></span>
        <span id="hud-rwr" class="warn" role="status" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div class="warp" role="group" aria-label="Time warp"><span class="warp-caption">WARP</span> ${WARP_LEVELS.map(level =>
        `<button type="button" data-warp="${level}" title="Set time warp to ×${level}">×${level}</button>`).join('')}</div>
    </div>`;
  plotTools.innerHTML = `
    <div class="tool-group">
      ${button('v', 'CENTER SHIP', 'Lit: the plot follows your ship. Press to center on the ship and follow it; press again, or pan, to stop following.', 'id="hud-center"')}
    </div>
    <div class="tool-group" role="group" aria-label="Zoom">
      <span class="tool-label">ZOOM</span>
      ${button('-', '', 'Zoom out', 'id="hud-zoom-out"')}
      ${button('+', '', 'Zoom in', 'id="hud-zoom-in"')}
    </div>
    <div class="tool-group">
      ${button('o', 'OBJ', 'Objective lines from your ship to every task mark and to the base, with bearing and range', 'id="hud-guides"')}
      ${button('y', 'TRUTH', 'Developer view: every object at its true place with its id, and each track tied to the object it follows', 'id="hud-truth" hidden')}
    </div>
    <div class="tool-group">
      ${button('e', 'CLR <b data-role="ghosts"></b>', 'Forget every contact no sensor holds (DR, DATUM) and every KIA wreck', 'data-role="clear"')}
    </div>
    <div class="plot-scale">
      <span>WIDTH <b id="hud-width"></b></span>
      <span>GRID <b id="hud-rings"></b></span>
    </div>`;
  panel.innerHTML = `
    <section class="instrument" data-box="nav" aria-labelledby="hud-nav-title">
      <h2 class="section" id="hud-nav-title">NAV</h2>
      <div class="row" title="Position in sector coordinates, the grid on the plot"><span>POS</span><span id="hud-pos"></span></div>
      <div class="row" title="Current linear speed"><span>SPD</span><span id="hud-spd"></span></div>
      <div class="row" title="Current linear acceleration from all thrusters"><span>ACC</span><span id="hud-acc"></span></div>
      <div class="row" title="Direction of travel"><span>CRS</span><span id="hud-crs"></span></div>
      <div class="row" title="Target velocity: the speed the autopilot is taking the ship to (its peak, or the speed it brakes to), from the flown preview"><span>TV</span><span id="hud-tv"></span></div>
      <div class="row" title="Heading of the ship's nose"><span>HDG</span><span id="hud-hdg"></span></div>
      <div class="row" title="Rate and direction of turn"><span>ROT</span><span id="hud-rot"></span></div>
    </section>
    <section class="instrument" data-box="engine" aria-labelledby="hud-engine-title">
      <h2 class="section" id="hud-engine-title">ENGINE</h2>
      <div class="row" title="Remaining and full-tank delta-v using the main engine"><span>ΔV</span><span id="hud-dv"></span></div>
      <div class="row"><span>FUEL</span><span id="hud-prop"></span></div>
      <div class="row" title="Delivered main-engine thrust as a percentage of rated thrust"><span>THR</span><span id="hud-thr"></span></div>
      <div id="hud-rcs" hidden>
        <div class="row" title="Translational thrust from the maneuvering jets"><span>RCS</span><span id="hud-rcs-translate"></span></div>
        <div class="row" title="Torque from the maneuvering jets. Positive is counterclockwise."><span>TQR</span><span id="hud-rcs-torque"></span></div>
      </div>
    </section>
    <section class="instrument nav-order" data-box="order" aria-labelledby="hud-order-title">
    <h2 class="section" id="hud-order-title">ORDER</h2>
    <div id="hud-order"></div>
    <div id="hud-nav-limit" class="warn" role="status"></div>
    <div id="hud-phase"></div>
    <div id="hud-route-fuel" hidden></div>
    <div id="hud-saturation" class="warn" role="status" hidden></div>
    <div class="buttons">
      ${button('t', 'PLOT', 'Click the plot to add waypoints while PLOT is on; any other key or button ends it', 'data-order="plot" id="hud-plot"')}
      ${button('c', 'COURSE', 'Click the plot once to set the destination', 'data-order="course-tool" id="hud-course-tool"')}
      ${button('h', 'STOP', 'Brake to a stop', 'data-order="stop"')}
      ${button('k', 'KEEP', 'Keep course through the final waypoint instead of stopping on it', 'data-order="course" id="hud-course"')}
    </div>
    </section>`;

  // Both stations share the same controls, selection and datalink rows.
  const station = document.createElement('aside');
  station.id = 'sensor-station';
  station.setAttribute('aria-label', 'Sensors and contacts');
  station.innerHTML = `
    <section class="instrument contacts-section" data-box="contacts" aria-labelledby="hud-contacts-title">
      <h2 class="section" id="hud-contacts-title">CONTACTS <span id="hud-contacts-count"></span></h2>
      <div class="contact head"></div>
      <div id="hud-contacts" class="contacts" role="listbox" aria-label="Contacts" tabindex="0" title="Click a contact or use the up and down arrows to select"></div>
    </section>
    <section class="instrument" data-box="target" aria-labelledby="hud-target-title">
      <h2 class="section" id="hud-target-title">TARGET<span id="hud-nav-contact-id" hidden></span></h2>
      <div id="hud-target"></div>
    </section>
    <section class="instrument nav-command-group nav-salvo" data-box="weapon" aria-labelledby="hud-weapons-title">
      <h2 class="section" id="hud-weapons-title">WEAPON CONTROL</h2>
      <div class="row" id="hud-tubes-row" title="Number of ready launch tubes"><span>TUBES</span><span id="hud-tubes"></span></div>
      <div class="tube-keys" id="hud-tube-list" data-role="tubes"></div>
      <div class="row" id="hud-magazine-row"><span>MAGAZINE</span><span id="hud-magazine" data-role="magazine"></span></div>
      <div class="row" id="hud-reload-row" title="Ship time until the next reloading tube is ready"><span>NEXT TUBE</span><span id="hud-reload"></span></div>
      <div class="row" id="hud-pds-row" title="Point defence: each mount engages one incoming torpedo automatically. Mounts ready / installed, then seconds of fire loaded + in reserve."><span id="hud-pds-label">PDS</span><span id="hud-pdc" data-role="pds"></span></div>
      <div class="buttons">
        ${button('space', '<span id="hud-fire-name">SALVO</span> <span id="hud-salvo-qty" class="salvo-qty" data-role="salvo-qty"></span>', 'Fire every ready tube at the selected track, one after another. A tube key fires that tube alone.', 'id="hud-fire" class="salvo-key" data-role="fire"')}
      </div>
      <div class="row" id="hud-weapon-state" data-role="state"></div>
    </section>
    <section class="instrument nav-command-group nav-salvo wpn-weapons" data-box="weapons" aria-labelledby="wpn-weapons-title">
      <h2 class="section" id="wpn-weapons-title">WEAPONS</h2>
      <div class="tube-rows" data-role="tubes"></div>
      <div class="row" title="Point defence: each mount engages one incoming torpedo automatically. Mounts ready / installed, then seconds of fire loaded + in reserve."><span>PDS</span><span data-role="pds"></span></div>
      <div class="buttons">
        ${button('space', '<span>SALVO</span> <span class="salvo-qty" data-role="salvo-qty"></span>', 'Fire every ready tube at the selected track, one after another. A tube key fires that tube alone.', 'class="salvo-key" data-role="fire"')}
      </div>
      <div class="row weapon-state" data-role="state"></div>
    </section>
    <section class="instrument" data-box="sensors" aria-labelledby="hud-sensors-title">
      <h2 class="section" id="hud-sensors-title">SENSORS</h2>
      <div class="row" data-weapon-only hidden title="Search radar range (set by the plot zoom or the scope range) and its frame time: every direction is revisited once per frame"><span>RNG/PPI</span><span id="hud-passive"></span></div>
      <div class="row" data-weapon-only hidden title="Our infrared signature: the drive plume, in percent of a full burn"><span>SIG</span><span id="hud-sig"></span></div>
      <ol id="hud-rwr-list" class="rwr-list" aria-label="Radar warning receiver: threats by bearing"></ol>
      <div class="buttons" id="hud-sensor-buttons">
        ${button('l', 'FC RADAR <b id="hud-fc"></b>', 'Toggle fire-control radar. It tracks a selected contact with a range solution and warns the target while illuminating it.', 'id="hud-fc-button"')}
        ${button('f', 'CH <b id="hud-channel"></b>', 'Shift the radar to the next channel, away from interference', 'data-weapon-only hidden')}
        ${button('n', 'MTI <b id="hud-mti-state"></b>', 'Toggle moving-target filtering of clutter', 'id="hud-mti" data-weapon-only hidden')}
      </div>
    </section>
    <section class="instrument nav-command-group nav-defence" data-box="ew" aria-labelledby="hud-ew-title">
      <h2 class="section" id="hud-ew-title">EW</h2>
      <div class="buttons" id="hud-ew-buttons">
        ${button('r', '<span id="hud-radar-name">RADAR</span> <b id="hud-radar"></b>', 'Toggle search and fire-control radars together', 'id="hud-radar-button"')}
        ${button('x', 'XPDR <b id="hud-xpdr"></b>', 'Toggle your transponder reply to IFF interrogations', 'id="hud-xpdr-button"')}
        ${button('j', 'JAM <b id="hud-jam"></b>', 'Toggle noise jamming', 'id="hud-jam-button"')}
        ${button('z', 'CHAFF <b id="hud-decoys"></b>', 'Deploy one decoy kit: radar chaff and an infrared flare', 'id="hud-chaff-button"')}
        ${button('g', 'DRFM <b id="hud-drfm"></b>', `Transmit false radar contacts for ${KESTREL_BLUEPRINT.ew.drfmActive_s} s. Reload takes ${KESTREL_BLUEPRINT.ew.drfmReload_s} s.`, 'id="hud-drfm-button"')}
      </div>
    </section>`;
  panel.parentElement?.append(station);
  const contactList = station.querySelector<HTMLElement>('#hud-contacts')!;
  const contactHeader = station.querySelector<HTMLElement>('.contact.head')!;
  let navHeader: boolean | undefined;
  const elements = new Map<string, HTMLElement>();
  const empty = document.createElement('div');
  empty.className = 'contact empty';
  empty.textContent = 'NO CONTACTS';
  function selectRow(row: HTMLElement): void {
    if (row.dataset.ownTorpedo !== undefined) selectContact({ kind: 'ownTorpedo', number: Number(row.dataset.ownTorpedo) });
    else selectContact({ kind: 'track', number: Number(row.dataset.track) });
  }
  contactList.addEventListener('click', event => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]');
    if (row) selectRow(row);
  });
  contactList.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = [...contactList.querySelectorAll<HTMLElement>('[role="option"]')];
    if (rows.length === 0) return;
    const selected = rows.findIndex(row => row.getAttribute('aria-selected') === 'true');
    const next = event.key === 'ArrowDown' ? Math.min(selected + 1, rows.length - 1) : Math.max(selected - 1, 0);
    selectRow(rows[next]);
    rows[next].scrollIntoView({ block: 'nearest' });
  });

  // CLEAR also sits on the WPN radar, beside its own plot controls.
  const scopeTools = document.querySelector<HTMLElement>('.scope-tools');
  scopeTools?.querySelector('#scope-zoom-out')?.insertAdjacentHTML('beforebegin', `${button('e', 'CLR <b data-role="ghosts"></b>', 'Forget every contact no sensor holds (DR, DATUM) and every KIA wreck', 'data-role="clear"')}`);
  for (const container of [plotTools, panel, station, ...(scopeTools ? [scopeTools] : [])]) {
    bindButtons(container, commands);
  }
  const clearButtons = [...document.querySelectorAll<HTMLButtonElement>('button[data-role="clear"]')];

  const el = (id: string): HTMLElement => document.getElementById(id)!;
  const time = el('hud-time');
  const receiver = el('hud-rwr');
  const spd = el('hud-spd');
  const tv = el('hud-tv');
  const pos = el('hud-pos');
  const crs = el('hud-crs');
  const hdg = el('hud-hdg');
  const rot = el('hud-rot');
  const dv = el('hud-dv');
  const prop = el('hud-prop');
  const thr = el('hud-thr');
  const rcs = el('hud-rcs');
  const rcsTranslate = el('hud-rcs-translate');
  const rcsTorque = el('hud-rcs-torque');
  const rcsLimit = ' / ' + (100 * RCS_CHANNEL_SHARE) + ' %';
  const order = el('hud-order');
  const phase = el('hud-phase');
  const routeFuel = el('hud-route-fuel');
  const saturation = el('hud-saturation');
  const centerButton = plotTools.querySelector<HTMLButtonElement>('#hud-center')!;
  const plotWidth = el('hud-width');
  const rings = el('hud-rings');
  const zoomIn = el('hud-zoom-in');
  const zoomOut = el('hud-zoom-out');
  const acc = el('hud-acc');
  const courseButton = el('hud-course');
  const warpButtons = WARP_LEVELS.map(level => {
    const button = top.querySelector<HTMLButtonElement>(`button[data-warp="${level}"]`)!;
    button.addEventListener('click', () => setWarp(level));
    return { button, level };
  });
  const sensorButtons = [...station.querySelectorAll<HTMLButtonElement>('[data-key="r"],[data-key="l"],[data-key="f"],[data-key="n"]')];
  const jamButton = station.querySelector<HTMLButtonElement>('#hud-jam-button')!;
  const xpdrButton = station.querySelector<HTMLButtonElement>('#hud-xpdr-button')!;
  const chaffButton = station.querySelector<HTMLButtonElement>('#hud-chaff-button')!;
  const weaponPanels = [...station.querySelectorAll<HTMLElement>('[data-box="weapon"], [data-box="weapons"]')].map(weaponPanel);
  const drfmButton = station.querySelector<HTMLButtonElement>('#hud-drfm-button')!;
  const plotButton = panel.querySelector<HTMLButtonElement>('[data-order="plot"]')!;
  const guidesButton = plotTools.querySelector<HTMLButtonElement>('#hud-guides')!;
  const truthButton = plotTools.querySelector<HTMLButtonElement>('#hud-truth')!;
  const courseToolButton = panel.querySelector<HTMLButtonElement>('[data-order="course-tool"]')!;
  const stopButton = panel.querySelector<HTMLButtonElement>('[data-order="stop"]')!;
  function updateContacts(view: ShipView, selected: ContactSelection, onNav: boolean): void {
    const seen = new Set<string>();
    let activeId = '';
    if (navHeader !== onNav) {
      const identity = '<span title="○ friendly, △ neutral, ◇ hostile. An asterisk marks the last IFF reply.">ID</span>';
      contactHeader.innerHTML = onNav
        ? `<span>TRK</span>${identity}<span title="Measured range in kilometres">RNG</span>`
        : `<span>TRK</span><span>SRC</span><span>BRG</span><span>RNG km</span><span title="Radial speed in km/s. Negative closes, positive opens. ~ means estimated from tracked motion; — means unavailable.">Vr</span>${identity}`;
      navHeader = onNav;
    }
    const contacts = contactRows(view, onNav ? 'navigation' : 'weapon');
    // CLEAR counts the contacts it would forget and is off when there are none.
    const ghosts = view.tracks.filter((track) => (track.pos !== null && track.status === eTrackStatus.Coasting) || track.assessment === eAssessment.Kia).length;
    for (const clear of clearButtons) {
      clear.disabled = ghosts === 0;
      setText(clear.querySelector<HTMLElement>('[data-role="ghosts"]')!, ghosts > 0 ? String(ghosts) : '');
    }
    setText(el('hud-contacts-count'), onNav ? String(contacts.length) : `· ${contacts.length}`);
    if (contacts.length > 0 && empty.parentNode === contactList) empty.remove();
    for (const [index, row] of contacts.entries()) {
      const { kind, number } = row.selection;
      const id = kind === 'track' ? `contact-${number}` : `own-torpedo-${number}`;
      seen.add(id);
      let node = elements.get(id);
      if (!node) {
        node = document.createElement('div');
        node.id = id;
        node.className = 'contact';
        node.setAttribute('role', 'option');
        if (kind === 'track') node.dataset.track = String(number);
        else node.dataset.ownTorpedo = String(number);
        elements.set(id, node);
      }
      if (node.children.length !== row.cells.length) node.replaceChildren(...row.cells.map(() => document.createElement('span')));
      const current = selected?.kind === kind && selected.number === number;
      if (current) activeId = id;
      node.classList.toggle('selected', current);
      if (node.getAttribute('aria-selected') !== String(current)) node.setAttribute('aria-selected', String(current));
      node.style.color = row.color;
      // A virtual contact (dead-reckoned or a datum) is dimmed: no sensor holds it.
      const virtual = row.mode === eTrackMode.DeadReckoning || row.mode === eTrackMode.Datum;
      if (node.style.opacity !== (virtual ? '0.55' : '')) node.style.opacity = virtual ? '0.55' : '';
      row.cells.forEach((value, i) => setText(node.children[i] as HTMLElement, value));
      const identityCell = node.children[onNav ? 1 : 5] as HTMLElement;
      if (identityCell.title !== row.identification) identityCell.title = row.identification;
      if (contactList.children[index] !== node) contactList.insertBefore(node, contactList.children[index] ?? null);
    }
    for (const [id, node] of elements) {
      if (seen.has(id)) continue;
      node.remove();
      elements.delete(id);
    }
    if (elements.size === 0 && empty.parentNode !== contactList) contactList.append(empty);
    if (activeId) contactList.setAttribute('aria-activedescendant', activeId);
    else contactList.removeAttribute('aria-activedescendant');
  }
  // The RWR annunciators: three fixed lamps, as on a warning panel. SIGNAL lights when a radar is
  // heard, LOCK (yellow) and SEEKER (red) light with the bearing of each threat; red when offline.
  const rwrList = el('hud-rwr-list');
  const rwrLamps = (['signal', 'lock', 'launch', 'seeker'] as const).map(kind => {
    const item = document.createElement('li');
    item.dataset.kind = kind;
    const name = document.createElement('b');
    name.textContent = { signal: 'SIGNAL', lock: 'LOCK', launch: 'LAUNCH', seeker: 'SEEKER' }[kind];
    const detail = document.createElement('span');
    item.append(name, detail);
    rwrList.append(item);
    return { item, detail };
  });
  function updateRwr(w: ShipView, offline: boolean): void {
    const bearings = (angles: readonly number[]) => angles.map(angle => String(Math.round(toBearingDeg(angle)) % 360).padStart(3, '0') + '°').join(' ');
    const states: [boolean, string][] = [
      [w.rwr.radarSignal, w.rwr.radarSignal ? 'HEARD' : ''],
      [w.rwr.lock, bearings(w.rwr.lockBearings)],
      [w.rwr.launch, bearings(w.rwr.launchBearings)],
      [w.rwr.seeker, bearings(w.rwr.seekerBearings)],
    ];
    states.forEach(([lit, detail], i) => {
      const { item, detail: text } = rwrLamps[i];
      const state = offline ? 'fail' : lit ? 'on' : 'off';
      if (item.dataset.state !== state) item.dataset.state = state;
      setText(text, offline ? 'OFF' : detail);
    });
  }
  const targetBody = el('hud-target');
  const contactBadge = el('hud-nav-contact-id');
  const navCard = createNavContactCard(contactBadge);
  let targetHtml: string | null = null;

  return {
    update(w: ShipView, warp: Warp, cam: Camera, model: HudModel): void {
      const controlsClosed = w.weapons.destroyed;
      const sensorsOffline = !w.radar.available;
      const ewOffline = !w.ew.available;
      const onNav = station.parentElement?.id === 'station-navigation';
      const nav = w.navigationEffectiveness;
      plotButton.disabled = controlsClosed || nav < 1;
      courseToolButton.disabled = controlsClosed || nav < 1;
      stopButton.disabled = controlsClosed || nav === 0;
      courseButton.toggleAttribute('disabled', controlsClosed || nav < 1);
      const fcOffline = !w.radar.fireControlAvailable;
      for (const button of sensorButtons) button.disabled = controlsClosed || (button.id === 'hud-fc-button' ? fcOffline : sensorsOffline);
      xpdrButton.disabled = controlsClosed;
      jamButton.disabled = controlsClosed || ewOffline;
      chaffButton.disabled = controlsClosed || ewOffline || w.ew.chaff === 0;
      drfmButton.disabled = controlsClosed || ewOffline || w.ew.drfmActive || w.ew.drfmReadyIn > 0;
      const navLimit = controlsClosed ? 'Bridge orders closed'
        : w.power === ePowerState.Scram ? 'REACTOR SCRAM · no thrust, no power · SOS on COMM'
        : w.power === ePowerState.Down ? 'POWER DOWN · no power · SOS on COMM'
        : nav === 0 ? 'Flight computer offline · coast only'
        : nav < 1 ? 'Flight computer damaged · stop or coast only' : '';
      setText(el('hud-nav-limit'), navLimit);
      // A SCRAM burns in alarm red, a POWER DOWN in orange, until the power is back.
      el('hud-nav-limit').classList.toggle('alarm', !controlsClosed && w.power === ePowerState.Scram);
      el('hud-nav-limit').classList.toggle('power-down', !controlsClosed && w.power === ePowerState.Down);
      setText(el('hud-callsign'), identityLabel(w.identity).toUpperCase());
      const searchState = sensorsOffline ? 'OFFLINE' : w.radar.on ? 'SEARCH' : 'OFF';
      let fireControlState = 'OFF';
      if (fcOffline) fireControlState = 'OFFLINE';
      // The key shows the mode only: the locked track's number is on the TARGET card.
      else if (w.radar.fireControlOn) fireControlState = w.lock === null ? 'STBY' : w.radar.illuminating ? 'ILLUM' : 'LOCK';
      let radarState = searchState;
      if (onNav && !sensorsOffline) {
        if (w.radar.fireControlOn && w.lock !== null) radarState = fireControlState;
        else if (w.radar.fireControlOn && !w.radar.on) radarState = 'FC STBY';
        else if (w.radar.on && !w.radar.fireControlOn) radarState = 'SEARCH ONLY';
      }
      setText(el('hud-radar'), radarState);
      setText(el('hud-fc'), fireControlState);
      setText(el('hud-channel'), CHANNEL_NAMES[w.radar.channel]);
      setText(el('hud-mti-state'), w.radar.mti ? 'ON' : 'OFF');
      const frame = w.radar.frame_s < 10 ? w.radar.frame_s.toFixed(1) : Math.round(w.radar.frame_s).toString();
      setText(el('hud-passive'), !w.radar.available ? 'OFFLINE' : w.radar.on ? `${kmNumber.format(w.radar.range_km)} km · ${frame} s` : 'OFF');
      setText(el('hud-sig'), `${Math.round(100 * w.throttle)} %`);
      setText(el('hud-xpdr'), w.transponderOn ? 'ON' : 'OFF');
      setText(el('hud-jam'), ewOffline ? 'OFFLINE' : w.ew.jammer ? 'ON' : 'OFF');
      let drfm = 'READY';
      if (w.ew.drfmActive) drfm = 'ACTIVE';
      else if (w.ew.drfmReadyIn > 0) drfm = clock(Math.ceil(w.ew.drfmReadyIn));
      setText(el('hud-drfm'), ewOffline ? 'OFFLINE' : drfm);
      setText(el('hud-decoys'), `×${w.ew.chaff}`);
      const mixedRadars = onNav && !sensorsOffline && w.radar.on !== w.radar.fireControlOn;
      setPressed(el('hud-radar-button'), mixedRadars ? 'mixed' : !sensorsOffline && w.radar.on);
      setPressed(el('hud-fc-button'), !fcOffline && w.radar.fireControlOn);
      setPressed(el('hud-mti'), w.radar.mti);
      setPressed(el('hud-xpdr-button'), w.transponderOn);
      setPressed(el('hud-jam-button'), w.ew.jammer);
      setPressed(drfmButton, !ewOffline && w.ew.drfmActive);
      updateRwr(w, !w.esmAvailable);
      const sensorLamp: Lamp = sensorsOffline ? 'fail' : null;
      for (const button of sensorButtons) {
        if (button.id !== 'hud-radar-button' && button.id !== 'hud-fc-button') setLamp(button, sensorLamp);
      }
      setLamp(jamButton, ewOffline ? 'fail' : null);
      setLamp(chaffButton, ewOffline ? 'fail' : null);
      setLamp(el('hud-radar-button'), sensorsOffline ? 'fail' : mixedRadars ? 'busy' : null);
      setLamp(el('hud-fc-button'), fcOffline ? 'fail' : w.radar.fireControlOn && w.lock === null ? 'busy' : null);
      setLamp(drfmButton, ewOffline ? 'fail' : !w.ew.drfmActive && w.ew.drfmReadyIn > 0 ? 'busy' : null);
      const helmLamp: Lamp = !controlsClosed && nav === 0 ? 'fail' : null;
      setLamp(stopButton, helmLamp);
      setLamp(courseButton, helmLamp);
      updateContacts(w, model.selected, onNav);
      const weapons = w.weapons;
      setText(el('hud-tubes'), `${weapons.tubesReady} / ${weapons.tubes} READY`);
      const bayOffline = weapons.bayEffectiveness <= 0 || weapons.destroyed;
      el('hud-reload-row').hidden = !onNav && (bayOffline || weapons.nextTubeReadyIn <= 0);
      const nextTube = weapons.nextTubeReadyIn > 0 ? clock(Math.ceil(weapons.nextTubeReadyIn)) : 'ALL READY';
      setText(el('hud-reload'), bayOffline ? 'OFFLINE' : nextTube);
      const availability = weaponControls(w, model.selected);
      // NAV's WEAPON CONTROL and WPN's WEAPONS are separate panels; only WEAPONS has the loaders.
      for (const panel of weaponPanels) renderWeaponPanel(panel, w, availability);
      const warning = warningText(w);
      if (receiver.textContent !== warning) {
        receiver.textContent = warning;
        receiver.style.color = receiverWarningColor(w);
      }
      if (onNav) {
        if (navCard.body.parentElement !== targetBody) targetBody.replaceChildren(navCard.body);
        navCard.update(w, model.selected);
        targetHtml = null;
      } else {
        contactBadge.hidden = true;
        const target = targetBlock(w, model.selected);
        if (targetHtml !== target) {
          targetBody.innerHTML = target;
          targetHtml = target;
        }
      }
      setPressed(centerButton, cam.followOffset !== null);
      setText(plotWidth, formatPlotDistance(cam.widthPx * cam.kmPerPx));
      setText(rings, formatPlotDistance(gridSpacingKm(cam)));
      zoomIn.toggleAttribute('disabled', cam.kmPerPx <= MIN_KM_PER_PX);
      zoomOut.toggleAttribute('disabled', cam.kmPerPx >= maxKmPerPx(cam) * 0.999);
      const speed = length(w.own.vel);
      setText(time, `T+ ${clockText(w.time)}`);
      setText(spd, `${speed.toFixed(3)} km/s`);
      const target = model.targetVelocity;
      const bound = target?.open ? (target.speedingUp ? '≥ ' : '≤ ') : '';
      setText(tv, target === null ? '---' : `${bound}${length(target.velocity).toFixed(3)} km/s`);
      setText(pos, `${kmNumber.format(w.own.pos.x)} / ${kmNumber.format(w.own.pos.y)} km`);
      setText(acc, `${(model.accel * 1000).toFixed(3)} m/s²`);
      setText(crs, speed > 0.001 ? pad3(toBearingDeg(angleOf(w.own.vel))) : '---');
      setText(hdg, pad3(toBearingDeg(w.own.heading)));
      setText(rot, turnRateText(w.own.angVel));
      setText(dv, `${model.dv.toFixed(2)} / ${model.dvFull.toFixed(2)} km/s`);
      const verniers = model.verniers;
      const percent = 100 * w.own.propellant / w.propellantCapacity;
      // Under half the tank: Δv shows yellow; empty: red (the way home is an SOS).
      dv.classList.toggle('warn', percent > 0 && percent < 50);
      dv.classList.toggle('alarm', percent === 0);
      let fill = percent.toFixed(1) + ' %';
      rcs.hidden = verniers === undefined;
      if (verniers) {
        if (percent === 0) fill = 'EMPTY';
        else if (percent < 0.1) fill = '<0.1 %';
        setText(rcsTranslate, Math.round(100 * verniers.translation) + rcsLimit);
        setText(rcsTorque, Math.round(100 * verniers.torque) + rcsLimit);
      }
      setText(prop, fill);
      prop.classList.toggle('alarm', verniers !== undefined && percent === 0);
      setText(thr, `${Math.round(w.throttle * 100)} %`);
      setPressed(courseButton, model.course);
      setPressed(plotButton, model.tool === 'plot');
      setPressed(guidesButton, model.guides === true);
      truthButton.hidden = model.truth === undefined;
      setPressed(truthButton, model.truth === true);
      setPressed(courseToolButton, model.tool === 'course');
      setText(order, model.order);
      setText(phase, `${w.phase.toUpperCase()} · ${statusLabel[w.status]}`);
      phase.classList.toggle('alarm', w.status === eOrderStatus.NoPropellant);
      phase.classList.toggle('warn', w.status === eOrderStatus.InsufficientDeltaV || w.status === eOrderStatus.Unverified);
      setText(routeFuel, model.routeFuel);
      routeFuel.hidden = !model.routeFuel;
      routeFuel.classList.toggle('warn', model.routeFuelWarning);
      // The autopilot asked for more than the hull can deliver: a planning error, shown, not hidden.
      saturation.hidden = !(w.saturation > 0);
      if (w.saturation > 0) setText(saturation, `THRUST LIMIT · ${Math.ceil(100 * w.saturation)} % SHORT`);
      warpButtons.forEach(({ button, level }) => {
        setPressed(button, level === warp);
      });
    },
  };
}
