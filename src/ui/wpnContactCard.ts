import { CmsTuning } from '../sim/sensors/units/CmsTuning';
import { visibleSelection, type ContactSelection } from '../game/contactSelection';
import { ContactReadout, type IContactField } from './ContactReadout';
import { contactIdentity } from '../game/contactIdentity';
import { CONTACT_COLORS } from '../render/tracks';
import { TorpedoCatalogue } from '../sim/weapons/catalog/TorpedoCatalogue';
import { ContactSymbol } from '../game/ContactSymbol';
import type { ShipView } from '../sim/ship/view';
import { angleOf, length, sub, toBearingDeg } from '../sim/vec';
import { InformationLadder } from '../sim/sensors/InformationLadder';
import { eTrackMode } from '../sim/sensors/enums';

/*
 * The WPN target card: the weapons officer's view of the selected contact. It is deliberately
 * separate from the NAV card (navContactCard.ts): the two stations evolve independently. WPN adds
 * what a firing solution needs to NAV's ARPA box: the track's position error and the closest point
 * of approach. Every value is upper case and every name an abbreviation, as on a console readout.
 */

const kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export type WpnReadout = IContactField;

function bearing(angle: number): string {
  return String(Math.round(toBearingDeg(angle)) % 360).padStart(3, '0') + '°';
}

/** The card always shows this many rows, a contact's rows written over them, so the box never jumps. */
export const WPN_CARD_ROWS = 15;
/** The card with nothing selected: a contact's rows, every value blank. */
const BLANK: WpnReadout[] = ['NAME', 'TYP', 'CLS', 'IFF', 'BRG', 'RNG', 'ERR', 'TQ', 'RV', 'CRS', 'SPD', 'CPA', 'TCPA', 'LCD'].map((label) => ({ label, value: '—' }));
BLANK.push(ContactReadout.Channels());

/** Signed radial velocity: minus closes, plus opens. */
const radialSpeed = (radial: number) => `${radial < 0 ? '−' : '+'}${Math.abs(radial).toFixed(2)} KM/S`;

/** The WPN card's rows for the selection, or null when nothing observable is selected. */
export function wpnContactDetails(view: ShipView, selection: ContactSelection): { id: string; description: string; color: string; fields: WpnReadout[] } | null {
  const selected = selection?.kind === 'track' ? visibleSelection(view, selection) : selection;
  // Charted bases and the fleet rescue report carry no weapon solution.
  if (!selected || selected.kind === 'base' || selected.kind === 'tug') return null;
  const id = String(selected.number).padStart(2, '0');
  if (selected.kind === 'ownTorpedo') {
    const own = view.torpedoes.find((t) => t.launchNumber === selected.number);
    if (!own) return null;
    const offset = sub(own.pos, view.own.pos);
    const range = length(offset);
    const relative = sub(own.vel, view.own.vel);
    const model = TorpedoCatalogue.ForRound(own);
    const fields: WpnReadout[] = [
      { label: 'TYP', value: 'OWN TORPEDO' },
      { label: 'CLS', value: model.code.toUpperCase() },
      ContactReadout.Support(own, view.time),
      ContactReadout.Evidence(own, view.time),
      { label: 'BRG', value: bearing(angleOf(offset)) },
      { label: 'RNG', value: `${kilometres.format(range)} KM` },
      // Its range rate from us, as a contact's RV.
      { label: 'RV', value: range > 0 ? radialSpeed((offset.x * relative.x + offset.y * relative.y) / range) : '—' },
      { label: 'TGT', value: `T${String(own.targetTrack).padStart(2, '0')}${own.trackAvailable ? '' : ' LOST'}` },
      { label: 'FLT', value: ContactReadout.Duration(own.flightTime) },
      { label: 'ΔV', value: ContactReadout.Drive(own) },
      { label: 'PHASE', value: `${ContactReadout.Navigation[own.navigationPhase]} ${ContactReadout.Law[own.law]}` },
      { label: 'HEAD', value: ContactReadout.Head(own) },
      { label: 'GUIDE', value: ContactReadout.Guidance(own) },
      { label: 'FUSE', value: own.armed ? 'ARMED' : 'SAFE' },
      { label: 'SPD', value: `${length(own.vel).toFixed(2)} KM/S` },
    ];
    return { id: `W${id}`, description: `Own torpedo W${id}`, color: CONTACT_COLORS.OwnTorpedo, fields };
  }

  const track = view.tracks.find((t) => t.number === selected.number);
  if (!track) return null;
  const symbol = new ContactSymbol(track, view.identity.side);
  const named = contactIdentity(track);
  const name = named?.full ?? (track.inert ? '—' : track.iff === null ? 'NO REPLY' : '—');
  const offset = track.pos && sub(track.pos, view.own.pos);
  const reading = new ContactReadout(track, view.own.pos);
  const datum = track.mode === eTrackMode.Datum;
  // An unread name or class is a dash: the word UNKNOWN belongs to the IFF row alone, and the NAME row
  // wears the contact's colour, so an unnamed hostile would read 'UNKNOWN' in red.
  const fields: WpnReadout[] = [
    { label: 'NAME', stale: named?.stale ?? false, value: name.toUpperCase(), title: named?.description },
    { label: 'TYP', ...ContactReadout.TypeLabel(track) },
    { label: 'CLS', ...ContactReadout.ProjectLabel(track) },
    { label: 'IFF', value: symbol.Iff },
    { label: 'BRG', value: reading.Bearing, title: reading.BearingTitle },
    { label: 'RNG', value: reading.DistanceLabel, title: reading.RangeTitle },
  ];
  // Every row stays on the card, a dash while it has no reading.
  // The radius the ship is within, as wide as the ellipse on the plot.
  const error = CmsTuning.ErrorSigmas * track.uncertainty;
  const degrees = CmsTuning.ErrorSigmas * track.errCross * 180 / Math.PI;
  const line = !offset && track.mode === eTrackMode.Bearing && Number.isFinite(degrees);
  fields.push({ label: 'ERR', value: line ? (degrees > 0 && degrees < .1 ? '<0.1°' : `±${degrees.toFixed(1)}°`)
    : !offset || !Number.isFinite(error) || error < 0 || track.mode === eTrackMode.Lost ? '—'
    : error > 0 && error < 1 ? '<1 KM' : `±${kilometres.format(error)} KM` });
  const quality = track.quality;
  const rounded = quality?.toFixed(2);
  const readingTq = rounded === '1.00' && quality !== 1 ? '>0.99'
    : rounded === '0.00' && quality !== 0 ? '<0.01' : rounded ?? '—';
  const detail = quality?.toFixed(4);
  fields.push({ label: 'TQ', value: readingTq,
    title: detail === '0.0000' && quality !== 0 ? '<0.0001' : detail });
  fields.push({ label: reading.Radial !== '—' && track.radialEstimated ? 'RV EST' : 'RV', value: reading.RadialLabel });
  const moving = !!offset && track.mature && !datum;
  fields.push({ label: 'CRS', value: reading.Course });
  fields.push({ label: 'SPD', value: reading.SpeedLabel, title: reading.SpeedTitle });
  // Closest point of approach if neither ship manoeuvres; none while the contact opens.
  let cpa = '—';
  let tcpaText = '—';
  if (offset && moving) {
    const relative = sub(track.vel, view.own.vel);
    const rate = relative.x * relative.x + relative.y * relative.y;
    const resolved = rate > 0 && InformationLadder.Speed(Math.sqrt(rate), track.velocitySigma) !== null;
    const tcpa = resolved ? -(offset.x * relative.x + offset.y * relative.y) / rate : 0;
    if (tcpa > 0) {
      cpa = `${kilometres.format(length({ x: offset.x + relative.x * tcpa, y: offset.y + relative.y * tcpa }))} KM`;
      tcpaText = ContactReadout.Duration(tcpa);
    }
  }
  fields.push({ label: 'CPA', value: cpa }, { label: 'TCPA', value: tcpaText });
  fields.push({ label: 'LCD', value: ContactReadout.Lifecycle(track) });
  fields.push(ContactReadout.Channels(view, track));
  return { id: `${symbol.Mark} T${id}`, description: `${symbol.Iff} contact T${id}`, color: symbol.Color, fields };
}

/** The WPN card's DOM: live values as text, rows reused between ticks so the box never jumps. */
export function createWpnContactCard(badge: HTMLElement) {
  const body = document.createElement('div');
  const list = document.createElement('dl');
  list.className = 'wpn-contact-details';
  body.append(list);
  // A fixed set of rows, written once: a selection fills them, the rest stay blank.
  const lines = Array.from({ length: WPN_CARD_ROWS }, () => {
    const row = document.createElement('div');
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    row.append(label, value);
    list.append(row);
    return { row, label, value };
  });
  let shown = '';

  return {
    body,
    update(view: ShipView, selected: ContactSelection) {
      const card = wpnContactDetails(view, selected);
      badge.hidden = !card;
      body.classList.toggle('contact-blank', !card);
      const key = card ? `${card.id}|${card.color}` : '';
      if (card && (shown !== key || badge.textContent !== card.id || badge.getAttribute('aria-label') !== card.description)) {
        badge.textContent = card.id;
        badge.setAttribute('aria-label', card.description);
        badge.style.color = card.color;
        body.style.setProperty('--contact-ink', card.color);
        shown = key;
      }
      const fields = card?.fields ?? BLANK;
      for (const [i, { row, label, value }] of lines.entries()) {
        const field: WpnReadout = fields[i] ?? { label: '', value: '' };
        row.classList.toggle('wpn-contact-stale', !!field.stale);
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
