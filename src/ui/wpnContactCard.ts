import { hasRadialEstimate, type ContactSelection } from '../game/contactSelection';
import { contactIdentity } from '../game/contactIdentity';
import { CONTACT_COLORS } from '../render/tracks';
import { TORPEDOES } from '../sim/weapons/torpedoBlueprints';
import { FLEET_CLASSES, trackRelation } from '../sim/ship/registry';
import type { ShipView } from '../sim/ship/view';
import { angleOf, length, sub, toBearingDeg } from '../sim/vec';
import { eGuidanceMode, eGuidanceLaw } from '../sim/weapons/enums';
import { eRelation, eStandardIdentity } from '../sim/ship/enums';
import { eAssessment, eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';

/*
 * The WPN target card: the weapons officer's view of the selected contact. It is deliberately
 * separate from the NAV card (navContactCard.ts): the two stations evolve independently. WPN adds
 * what a firing solution needs to NAV's ARPA box: the track's position error and the closest point
 * of approach. Every value is upper case and every name an abbreviation, as on a console readout.
 */

const kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const marks = { [eRelation.Friendly]: '○', [eRelation.Neutral]: '△', [eRelation.Hostile]: '◇', [eRelation.Unknown]: '□' } as const satisfies Record<eRelation, string>;
const SEEKERS = { [eGuidanceMode.SemiActive]: 'SARH', [eGuidanceMode.Active]: 'ARH', [eGuidanceMode.AntiRadiation]: 'ARM', [eGuidanceMode.Infrared]: 'IR', [eGuidanceMode.Command]: 'CMD' } as const satisfies Record<eGuidanceMode, string>;
/** Standard identity, short enough for one row. */
const IDENTITIES = {
  [eStandardIdentity.Pending]: 'PENDING', [eStandardIdentity.Unknown]: 'UNKNOWN', [eStandardIdentity.AssumedFriend]: 'ASM FRIEND',
  [eStandardIdentity.Friend]: 'FRIEND', [eStandardIdentity.Neutral]: 'NEUTRAL', [eStandardIdentity.Suspect]: 'SUSPECT', [eStandardIdentity.Hostile]: 'HOSTILE',
} as const satisfies Record<eStandardIdentity, string>;
/** A fleet class's name, as the classifier labels its hypothesis, to its type code (Corvette → FS). */
const CLASS_CODES = new Map<string, string>(Object.values(FLEET_CLASSES).map((fleetClass) => [fleetClass.name, fleetClass.prefix]));
const SOURCES = [eTrackSource.Radar, eTrackSource.Passive, eTrackSource.Esm, eTrackSource.Infrared] as const;

export interface WpnReadout {
  label: string;
  value: string;
  /** A remembered value, no longer confirmed: shown dimmed. */
  stale?: boolean;
  title?: string;
  /** A fixed row of letter lamps instead of text (the sources). */
  lamps?: { letter: string; on: boolean }[];
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = String(Math.floor(whole / 60) % 60).padStart(2, '0');
  const s = String(whole % 60).padStart(2, '0');
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
}

function bearing(angle: number): string {
  return String(Math.round(toBearingDeg(angle)) % 360).padStart(3, '0') + '°';
}

/** The card always shows this many rows, a contact's rows written over them, so the box never jumps. */
export const WPN_CARD_ROWS = 13;
/** The card with nothing selected: a contact's rows, every value blank. */
const BLANK: WpnReadout[] = ['NAME', 'CLS', 'ID', 'BRG', 'RNG', 'ERR', 'RV', 'CRS', 'SPD', 'CPA', 'TCPA', 'LCD'].map((label) => ({ label, value: '—' }));
BLANK.push({ label: 'SRC', value: SOURCES.join(' '), lamps: SOURCES.map((letter) => ({ letter, on: false })) });

/** Signed radial velocity: minus closes, plus opens. */
const radialSpeed = (radial: number) => `${radial < 0 ? '−' : '+'}${Math.abs(radial).toFixed(2)} km/s`;

function classCode(label: string): string {
  return (CLASS_CODES.get(label) ?? label).toUpperCase();
}

/** The WPN card's rows for the selection, or null when nothing observable is selected. */
export function wpnContactDetails(view: ShipView, selected: ContactSelection): { id: string; description: string; color: string; fields: WpnReadout[] } | null {
  // A charted base is a NAV object: no weapon solution.
  if (!selected || selected.kind === 'base') return null;
  const id = String(selected.number).padStart(2, '0');
  if (selected.kind === 'ownTorpedo') {
    const own = view.torpedoes.find((t) => t.launchNumber === selected.number);
    if (!own) return null;
    const offset = sub(own.pos, view.own.pos);
    const range = length(offset);
    const relative = sub(own.vel, view.own.vel);
    const phase = own.seekerOn ? `TERM ${own.mode === null ? 'SEARCH' : SEEKERS[own.mode]}` : 'MID';
    const fields: WpnReadout[] = [
      { label: 'CLS', value: TORPEDOES[own.type].code.toUpperCase() },
      { label: 'LINK', value: 'OWN' },
      { label: 'BRG', value: bearing(angleOf(offset)) },
      { label: 'RNG', value: `${kilometres.format(range)} km` },
      // Its range rate from us, as a contact's RV.
      { label: 'RV', value: range > 0 ? radialSpeed((offset.x * relative.x + offset.y * relative.y) / range) : '—' },
      { label: 'TGT', value: `T${String(own.targetTrack).padStart(2, '0')}${own.trackAvailable ? '' : ' LOST'}` },
      { label: 'FLT', value: clock(own.flightTime) },
      { label: 'PHASE', value: `${phase} ${own.law === eGuidanceLaw.Pursuit ? 'PP' : 'PN'}` },
      { label: 'FUSE', value: own.armed ? 'ARMED' : 'SAFE' },
      { label: 'SPD', value: `${length(own.vel).toFixed(2)} km/s` },
    ];
    return { id: `W${id}`, description: `Own torpedo W${id}`, color: CONTACT_COLORS.ownTorpedo, fields };
  }

  const track = view.tracks.find((t) => t.number === selected.number);
  if (!track) return null;
  const reply = track.iff ?? track.lastIff;
  const relation = trackRelation(view.identity.side, track);
  const sure = (value: string, firm?: boolean) => (firm ? value : `${value}?`);
  const replyClass = (claim: NonNullable<typeof reply>) => `${FLEET_CLASSES[claim.fleetClass].prefix}${claim.rank ? ` ${claim.rank}` : ''}`;
  const named = contactIdentity(track);
  const name = named?.full ?? (track.iff === null ? 'NO REPLY' : '—');
  const ladder = track.classGuess ? `${sure(classCode(track.classGuess), track.classSure)}${track.rankGuess ? ` ${sure(track.rankGuess, track.rankSure)}` : ''}`
    : track.rankGuess ? `${sure(track.category ?? 'VESSEL', track.categorySure)} ${sure(track.rankGuess, track.rankSure)}`
    : track.category ? sure(track.category, track.categorySure) : '—';
  const offset = track.pos && sub(track.pos, view.own.pos);
  const datum = track.mode === eTrackMode.Datum;
  // An unread name or class is a dash: the word UNKNOWN belongs to the ID row alone, and the NAME row
  // wears the contact's colour, so an unnamed hostile would read 'UNKNOWN' in red.
  const fields: WpnReadout[] = [
    { label: 'NAME', stale: named?.stale ?? false, value: name.toUpperCase(), title: named?.description },
    { label: 'CLS', stale: !track.iff && !track.classGuess && !!reply, value: track.iff ? replyClass(track.iff) : track.classGuess || !reply ? ladder : replyClass(reply) },
    { label: 'ID', value: IDENTITIES[track.identity ?? eStandardIdentity.Pending] },
    { label: 'BRG', value: bearing(offset ? angleOf(offset) : track.bearing) },
    { label: 'RNG', value: offset ? `${kilometres.format(length(offset))} km` : '—' },
  ];
  // Every row stays on the card, a dash while it has no reading.
  // The firing solution's quality: the one-sigma position error, growing while the track coasts.
  fields.push({ label: 'ERR', value: offset ? `±${kilometres.format(track.uncertainty)} km` : '—' });
  const radial = hasRadialEstimate(track);
  fields.push({ label: radial && track.radialEstimated ? 'RV EST' : 'RV', value: radial ? radialSpeed(track.radial) : '—' });
  const moving = !!offset && track.mature && !datum;
  const speed = length(track.vel);
  fields.push({ label: 'CRS', value: moving && speed > 0.001 ? bearing(angleOf(track.vel)) : '—' });
  fields.push({ label: 'SPD', value: moving ? `${speed.toFixed(2)} km/s` : '—' });
  // Closest point of approach if neither ship manoeuvres; none while the contact opens.
  let cpa = '—';
  let tcpaText = '—';
  if (offset && moving) {
    const relative = sub(track.vel, view.own.vel);
    const rate = relative.x * relative.x + relative.y * relative.y;
    const tcpa = rate > 0 ? -(offset.x * relative.x + offset.y * relative.y) / rate : 0;
    if (tcpa > 0) {
      cpa = `${kilometres.format(length({ x: offset.x + relative.x * tcpa, y: offset.y + relative.y * tcpa }))} km`;
      tcpaText = clock(tcpa);
    }
  }
  fields.push({ label: 'CPA', value: cpa }, { label: 'TCPA', value: tcpaText });
  const mode = track.mode ?? (track.status === eTrackStatus.Confirmed ? eTrackMode.Tracking : eTrackMode.DeadReckoning);
  let lcd: string = mode;
  if (mode === eTrackMode.Passive) lcd = `PSV ${clock(track.sinceRange ?? track.age)}`;
  else if (mode === eTrackMode.DeadReckoning || mode === eTrackMode.Datum || mode === eTrackMode.Lost) lcd = `${mode} ${clock(track.age)}`;
  if (track.assessment === eAssessment.Hit) lcd = `${mode} HIT`;
  else if (track.assessment) lcd = track.assessment;
  fields.push({ label: 'LCD', value: lcd });
  fields.push({ label: 'SRC', value: SOURCES.join(' '), lamps: SOURCES.map((letter) => ({ letter, on: track.sources.includes(letter) })) });
  return { id: `${marks[relation]} T${id}`, description: `${relation} contact T${id}`, color: CONTACT_COLORS[relation], fields };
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
      if (card && (shown !== key || badge.textContent !== card.id)) {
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
        if (label.textContent !== field.label) label.textContent = field.label;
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
