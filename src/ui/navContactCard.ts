import { eStandardIdentity } from '../sim/sensors/enums';
import { visibleSelection, type ContactSelection } from '../game/contactSelection';
import { ContactReadout, type IContactField } from './ContactReadout';
import { contactIdentity } from '../game/contactIdentity';
import { CONTACT_COLORS } from '../render/tracks';
import { TorpedoCatalogue } from '../sim/weapons/catalog/TorpedoCatalogue';
import { sideNames } from '../sim/factions';
import { eBaseKind, eTugPhase } from '../game/enums';
import type { ITugMark } from '../game/sector';
import type { Base } from '../game/sectorMap';
import { baseColor } from '../render/sectorChart';
import type { ShipView } from '../sim/ship/view';
import { angleOf, dot, length, sub, toBearingDeg } from '../sim/vec';
import { ContactSymbol } from '../game/ContactSymbol';

const kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

interface Readout extends IContactField
{
    wide?: boolean;
}


/** The card always shows this many rows, a contact's rows written over them, so the box never jumps. */
export const NAV_CARD_ROWS = 11;
/** The card with nothing selected: a contact's rows, every value blank. */
const BLANK: Readout[] = ['NAME', 'TYP', 'CLS', 'IFF', 'BRG', 'RNG', 'RV', 'CRS', 'SPD', 'LCD'].map(label => ({ label, value: '—', wide: true }));
BLANK.push({ ...ContactReadout.Channels(), wide: true });

/** Signed radial velocity: minus closes, plus opens. */
const radialSpeed = (radial: number) => (radial < 0 ? '−' : '+') + Math.abs(radial).toFixed(2) + ' KM/S';

function bearing(angle: number): string {
  return String(Math.round(toBearingDeg(angle)) % 360).padStart(3, '0') + '°';
}

const BASE_KINDS = { [eBaseKind.FleetBase]: 'FLEET BASE', [eBaseKind.NavalBase]: 'NAVAL BASE', [eBaseKind.Outpost]: 'OUTPOST', [eBaseKind.Port]: 'TRADE PORT' } as const satisfies Record<eBaseKind, string>;

/** A charted base: what and whose it is, where from us, how big, and the groups based there. */
function baseDetails(view: ShipView, base: Base) {
  const offset = sub(base.pos, view.own.pos);
  const ships = base.garrison.reduce((sum, group) => sum + group.length, 0);
  const fields: Readout[] = [
    { label: 'NAME', wide: true, value: base.name.toUpperCase() },
    { label: 'TYPE', wide: true, value: BASE_KINDS[base.kind] },
    { label: 'SIDE', wide: true, value: sideNames(base.side).name.toUpperCase() },
    { label: 'BRG', wide: true, value: bearing(angleOf(offset)) },
    { label: 'RNG', wide: true, value: kilometres.format(length(offset)) + ' KM' },
    { label: 'SIZE', wide: true, value: kilometres.format(2 * base.radius_km) + ' KM' },
    // Fleet intelligence: the groups based there and not out on the plot.
    { label: 'BASED', wide: true, value: base.garrison.length ? `${base.garrison.length} GROUP${base.garrison.length > 1 ? 'S' : ''}, ${ships} SHIPS` : '—' },
  ];
  const id = 'B' + String(base.id).padStart(2, '0');
  return { id: '▣ ' + id, description: `${sideNames(base.side).adjective} ${BASE_KINDS[base.kind].toLowerCase()} ${base.name}`, color: baseColor(base), fields };
}

/** The rescue ship's own fleet report stays distinct from a local T-number. */
function tugDetails(view: ShipView, mark: ITugMark)
{
    const offset = sub(mark.pos, view.own.pos);
    const range = length(offset);
    const speed = length(mark.vel);
    const radial = range > 0 ? dot(offset, sub(mark.vel, view.own.vel)) / range : 0;
    const inbound = mark.phase === eTugPhase.Inbound;
    const phase = inbound ? 'INTERCEPT' : mark.phase === eTugPhase.Alongside ? 'REPAIR' : 'RTB';
    const fields: Readout[] = [
        { label: 'NAME', value: mark.name.toUpperCase(), wide: true },
        { label: 'TASK', value: 'SOS / ' + phase, wide: true },
        { label: 'BRG', value: range > 0 ? bearing(angleOf(offset)) : '—', wide: true },
        { label: 'RNG', value: kilometres.format(range) + ' KM', wide: true },
        { label: 'RV', value: range > 0 ? radialSpeed(radial) : '—', wide: true },
        { label: 'CRS', value: speed > 0 ? bearing(angleOf(mark.vel)) : '—', wide: true },
        { label: 'SPD', value: speed.toFixed(2) + ' KM/S', wide: true },
    ];
    if (mark.phase !== eTugPhase.Returning)
        fields.push({ label: inbound ? 'ETA' : 'REPAIR', value: mark.remaining.toUpperCase(), wide: true });
    return { id: '○ TUG', description: 'Fleet report, ' + mark.name, color: CONTACT_COLORS[eStandardIdentity.Friend], fields };
}

/** Only observed tracks, transponder replies, our own datalinks and the sector chart reach this card. */
export function navContactDetails(view: ShipView, selection: ContactSelection, bases: readonly Base[] = [], tug: ITugMark | null = null) {
  const selected = selection?.kind === 'track' ? visibleSelection(view, selection) : selection;
  if (!selected) return null;
  if (selected.kind === 'tug') return tug?.id === selected.number ? tugDetails(view, tug) : null;
  if (selected.kind === 'base') {
    const base = bases.find(b => b.id === selected.number);
    return base ? baseDetails(view, base) : null;
  }
  const id = String(selected.number).padStart(2, '0');
  if (selected.kind === 'ownTorpedo') {
    const own = view.torpedoes.find(t => t.launchNumber === selected.number);
    if (!own) return null;
    const offset = sub(own.pos, view.own.pos);
    const range = length(offset);
    const relative = sub(own.vel, view.own.vel);
    const model = TorpedoCatalogue.ForRound(own);
    const fields: Readout[] = [
      { label: 'TYP', value: 'OWN TORPEDO', wide: true },
      { label: 'CLS', value: model.code.toUpperCase(), wide: true },
      { label: 'BRG', value: bearing(angleOf(offset)), wide: true },
      { label: 'RNG', value: kilometres.format(range) + ' KM', wide: true },
      // Its range rate from us, as a contact's RV.
      { label: 'RV', value: range > 0 ? radialSpeed((offset.x * relative.x + offset.y * relative.y) / range) : '—', wide: true },
      { label: 'TARGET', value: 'T' + String(own.targetTrack).padStart(2, '0') + (own.trackAvailable ? '' : ' LOST'), wide: true },
      { label: 'FLIGHT', value: Math.floor(own.flightTime) + ' S', wide: true },
      { label: 'ΔV', value: ContactReadout.Drive(own), wide: true },
      { label: 'PHASE', value: ContactReadout.Flight(own), wide: true },
      { label: 'FUSE', value: own.armed ? 'ARMED' : 'SAFE', wide: true },
      { label: 'SPD', value: length(own.vel).toFixed(2) + ' KM/S', wide: true },
    ];
    return { id: 'W' + id, description: 'Own torpedo W' + id, color: CONTACT_COLORS.OwnTorpedo, fields };
  }

  const track = view.tracks.find(t => t.number === selected.number);
  if (!track) return null;
  const symbol = new ContactSymbol(track, view.identity.side);
  const named = contactIdentity(track);
  const name = (named?.full ?? (track.inert ? '—' : track.iff === null ? 'NO REPLY' : '—')).toUpperCase();
  const reading = new ContactReadout(track, view.own.pos);
  // One column, as an ARPA target box: who it is, where it is, how it moves, and how fresh. The
  // track number is the card's badge; its error and the full source names are on WPN.
  const fields: Readout[] = [
    // A previous IFF reply (the contact no longer answers) is shown dimmed.
    { label: 'NAME', wide: true, stale: named?.stale ?? false, value: name, title: named?.description },
    { label: 'TYP', wide: true, ...ContactReadout.TypeLabel(track) },
    { label: 'CLS', wide: true, ...ContactReadout.ProjectLabel(track) },
    { label: 'IFF', wide: true, value: symbol.Iff },
    { label: 'BRG', wide: true, value: reading.Bearing, title: reading.BearingTitle },
    { label: 'RNG', wide: true, value: reading.DistanceLabel, title: reading.RangeTitle },
  ];
  // Every row stays on the card, a dash while it has no reading.
  fields.push({ label: reading.Radial !== '—' && track.radialEstimated ? 'RV EST' : 'RV', wide: true, value: reading.RadialLabel });
  // Course and speed; the closest point of approach is a WEAPON station number.
  fields.push({ label: 'CRS', wide: true, value: reading.Course });
  fields.push({ label: 'SPD', wide: true, value: reading.SpeedLabel, title: reading.SpeedTitle });
  fields.push({ label: 'LCD', wide: true, value: ContactReadout.Lifecycle(track) });
  // Sources as a fixed row of lamps: lit when that sensor feeds the track.
  fields.push({ ...ContactReadout.Channels(view, track), wide: true });
  // The classifier's evidence and the contact's spectrum are WPN material: NAV keeps the ARPA box.
  return { id: symbol.Mark + ' T' + id, description: symbol.Iff + ' contact T' + id, color: symbol.Color, fields };
}

/** Keep live values as text so names are displayed literally and the card stays stable between ticks. */
export function createNavContactCard(badge: HTMLElement) {
  const body = document.createElement('div');
  const list = document.createElement('dl');
  list.className = 'nav-contact-details';
  body.append(list);
  // A fixed set of rows, written once: a selection fills them, the rest stay blank.
  const lines = Array.from({ length: NAV_CARD_ROWS }, () => {
    const row = document.createElement('div');
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    row.append(label, value);
    list.append(row);
    return { row, label, value };
  });
  let shownColor = '';

  return {
    body,
    update(view: ShipView, selected: ContactSelection, bases: readonly Base[] = [], tug: ITugMark | null = null) {
      const card = navContactDetails(view, selected, bases, tug);
      badge.hidden = !card;
      body.classList.toggle('contact-blank', !card);
      if (card && (shownColor !== card.color || badge.textContent !== card.id || badge.getAttribute('aria-label') !== card.description)) {
        badge.textContent = card.id;
        badge.setAttribute('aria-label', card.description);
        badge.style.color = card.color;
        body.style.setProperty('--contact-ink', card.color);
        shownColor = card.color;
      }
      const fields = card?.fields ?? BLANK;
      for (const [i, { row, label, value }] of lines.entries()) {
        const field: Readout = fields[i] ?? { label: '', value: '', wide: true };
        row.classList.toggle('contact-wide', !!field.wide);
        row.classList.toggle('contact-iff', field.label === 'NAME');
        row.classList.toggle('contact-stale', !!field.stale);
        const band = field.label === 'BRG' ? 'kinematics' : field.label === 'LCD' ? 'state' : '';
        if ((row.dataset.band ?? '') !== band) {
          if (band) row.dataset.band = band;
          else delete row.dataset.band;
        }
        if (label.textContent !== field.label) label.textContent = field.label;
        const labelTip = ContactReadout.FieldDescriptions[field.label] ?? '';
        if (label.title !== labelTip) label.title = labelTip;
        if (value.title !== (field.title ?? '')) value.title = field.title ?? '';
        if (field.lamps) {
          if (value.childElementCount !== field.lamps.length) {
            value.replaceChildren(...field.lamps.map(() => document.createElement('span')));
            value.className = 'source-lamps';
          }
          for (const [k, lamp] of field.lamps.entries()) {
            const span = value.children[k] as HTMLElement;
            if (span.textContent !== lamp.letter) span.textContent = lamp.letter;
            span.dataset.on = String(lamp.on);
          }
        } else {
          if (value.className) value.className = '';
          if (value.textContent !== field.value) value.textContent = field.value;
        }
      }
    },
  };
}
