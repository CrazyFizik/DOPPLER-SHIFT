import { hasRadialEstimate, type ContactSelection } from '../game/contactSelection';
import { CONTACT_COLORS } from '../render/tracks';
import { TORPEDOES } from '../sim/weapons/torpedoBlueprints';
import { FLEET_CLASSES, trackRelation } from '../sim/ship/registry';
import type { ShipView } from '../sim/ship/view';
import { angleOf, length, sub, toBearingDeg } from '../sim/vec';
import { eSeekerMode, eGuidanceLaw } from '../sim/weapons/enums';
import { eRelation } from '../sim/ship/enums';
import { eTrackMode, eTrackSource, eTrackStatus, eAssessment } from '../sim/sensors/enums';

const kilometres = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const marks = { [eRelation.Friendly]: '○', [eRelation.Neutral]: '△', [eRelation.Hostile]: '◇', [eRelation.Unknown]: '□' } as const satisfies Record<eRelation, string>;
const SEEKER_NAMES = { [eSeekerMode.SemiActive]: 'semi-active', [eSeekerMode.Active]: 'active',
  [eSeekerMode.AntiRadiation]: 'anti-radiation', [eSeekerMode.Infrared]: 'infrared' } as const satisfies Record<eSeekerMode, string>;

interface Readout {
  label: string;
  value: string;
  wide?: boolean;
  /** A remembered value, no longer confirmed: shown dimmed. */
  stale?: boolean;
  /** A fixed row of letter lamps instead of text (the sources). */
  lamps?: { letter: string; on: boolean }[];
}

/** Track sources: radar, passive radar, ESM, infrared. */
const SOURCES = [eTrackSource.Radar, eTrackSource.Passive, eTrackSource.Esm, eTrackSource.Infrared] as const;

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

/** Only observed tracks, transponder replies and our own datalinks reach this card. */
export function navContactDetails(view: ShipView, selected: ContactSelection) {
  if (!selected) return null;
  const id = String(selected.number).padStart(2, '0');
  if (selected.kind === 'ownTorpedo') {
    const own = view.torpedoes.find(t => t.launchNumber === selected.number);
    if (!own) return null;
    const offset = sub(own.pos, view.own.pos);
    const fields: Readout[] = [
      { label: 'CLASS', value: 'Torpedo ' + TORPEDOES[own.type].code, wide: true },
      { label: 'LINK', value: 'Own datalink', wide: true },
      { label: 'BRG', value: bearing(angleOf(offset)) },
      { label: 'RNG', value: kilometres.format(length(offset)) + ' km' },
      { label: 'TARGET', value: 'T' + String(own.targetTrack).padStart(2, '0') + (own.trackAvailable ? '' : ' · Lost') },
      { label: 'FLIGHT', value: Math.floor(own.flightTime) + ' s' },
      { label: 'PHASE', value: (own.seekerOn ? 'Terminal · ' + (own.mode === null ? 'searching' : SEEKER_NAMES[own.mode]) : 'Midcourse') + (own.law === eGuidanceLaw.Pursuit ? ' · PP' : ' · PN') },
      { label: 'FUSE', value: own.armed ? 'Armed' : 'Safe' },
      { label: 'SPD', value: length(own.vel).toFixed(2) + ' km/s' },
    ];
    return { id: 'W' + id, description: 'Own torpedo W' + id, color: CONTACT_COLORS.ownTorpedo, fields };
  }

  const track = view.tracks.find(t => t.number === selected.number);
  if (!track) return null;
  const reply = track.iff ?? track.lastIff;
  const relation = trackRelation(view.identity.side, track);
  const sure = (value: string, firm?: boolean) => (firm ? value : `${value}?`);
  const replyClass = (claim: NonNullable<typeof reply>) => `${FLEET_CLASSES[claim.fleetClass].name}${claim.rank ? ` · ${claim.rank}` : ''}`;
  // The hull, by what holds it: a current IFF reply, the hull its fingerprint names, the last reply.
  const name = track.iff ? `${track.iff.pennant} ${track.iff.name}`
    : track.hull ? sure(`${track.hull.pennant} ${track.hull.name}`, track.hullSure)
    : reply ? `${reply.pennant} ${reply.name}` : track.iff === null ? 'No reply' : 'Unknown';
  // The classifier's ladder (§7.6): category, then rank, then class; "?" until each is firm.
  const ladder = track.classGuess ? `${sure(track.classGuess, track.classSure)}${track.rankGuess ? ` · ${sure(track.rankGuess, track.rankSure)}` : ''}`
    : track.rankGuess ? `${sure(track.category ?? 'VESSEL', track.categorySure)} · ${sure(track.rankGuess, track.rankSure)}`
    : track.category ? sure(track.category, track.categorySure) : 'Unknown';
  const offset = track.pos && sub(track.pos, view.own.pos);
  // One column, as an ARPA target box: who it is, where it is, how it moves, and how fresh. The
  // track number is the card's badge; its error and the full source names are on WPN.
  const fields: Readout[] = [
    // A previous IFF reply (the contact no longer answers) is shown dimmed.
    { label: 'NAME', wide: true, stale: !track.iff && !track.hull && !!reply, value: name },
    // Class and rank (I–IV): what the ship is and what it is worth. A current reply gives both;
    // else the classifier's ladder; else what the last reply claimed.
    { label: 'CLS', wide: true, stale: !track.iff && !track.classGuess && !!reply,
      value: track.iff ? replyClass(track.iff) : track.classGuess || !reply ? ladder : replyClass(reply) },
    // Standard identity: friend, hostile, suspect… (PENDING until the CMS holds the track).
    { label: 'ID', wide: true, value: track.identity ?? 'PENDING' },
    { label: 'BRG', wide: true, value: bearing(offset ? angleOf(offset) : track.bearing) },
    { label: 'RNG', wide: true, value: offset ? kilometres.format(length(offset)) + ' km' : '—' },
  ];
  const datum = track.mode === eTrackMode.Datum;
  // Signed radial velocity: minus closes, plus opens.
  if (hasRadialEstimate(track)) {
    fields.push({ label: track.radialEstimated ? 'RV EST' : 'RV', wide: true,
      value: (track.radial < 0 ? '−' : '+') + Math.abs(track.radial).toFixed(2) + ' km/s' });
  }
  if (offset && track.mature && !datum) {
    // Course and speed; the closest point of approach is a WEAPON station number.
    const speed = length(track.vel);
    fields.push({ label: 'CRS', wide: true, value: speed > 0.001 ? bearing(angleOf(track.vel)) : '—' });
    fields.push({ label: 'SPD', wide: true, value: speed.toFixed(2) + ' km/s' });
  }
  // What holds it now, and for PSV and DR how long since the last range (DR: since any contact).
  const mode = track.mode ?? (track.status === eTrackStatus.Confirmed ? eTrackMode.Tracking : eTrackMode.DeadReckoning);
  let lcd: string = mode;
  if (mode === eTrackMode.Passive) lcd = `PSV ${clock(track.sinceRange ?? track.age)}`;
  else if (mode === eTrackMode.DeadReckoning || mode === eTrackMode.Datum || mode === eTrackMode.Lost) lcd = `${mode} ${clock(track.age)}`;
  // Battle damage assessment in the same fixed row: HIT beside the mode; MIA (silent and cold
  // since the hit) and KIA (seen to blow) in its place.
  if (track.assessment === eAssessment.Hit) lcd = `${mode} · HIT`;
  else if (track.assessment) lcd = track.assessment;
  fields.push({ label: 'LCD', wide: true, value: lcd });
  // Sources as a fixed row of lamps: lit when that sensor feeds the track.
  fields.push({ label: 'SRC', wide: true, value: SOURCES.join(' '), lamps: SOURCES.map((letter) => ({ letter, on: track.sources.includes(letter) })) });
  // The evidence the classifier weighed: what was measured, and what is missing. The verdict on a
  // contact that never resolves is the player's.
  for (const clue of track.clues ?? []) fields.push({ label: '·', wide: true, value: clue });
  return { id: marks[relation] + ' T' + id, description: relation + ' contact T' + id, color: CONTACT_COLORS[relation], fields };
}

/** Keep live values as text so names are displayed literally and the card stays stable between ticks. */
export function createNavContactCard(badge: HTMLElement) {
  const body = document.createElement('div');
  const empty = document.createElement('div');
  empty.className = 'contact empty';
  empty.textContent = 'Select a contact';
  const list = document.createElement('dl');
  list.className = 'nav-contact-details';
  body.append(empty, list);
  const lines: { row: HTMLDivElement; label: HTMLElement; value: HTMLElement }[] = [];

  return {
    body,
    update(view: ShipView, selected: ContactSelection) {
      const card = navContactDetails(view, selected);
      empty.hidden = !!card;
      list.hidden = !card;
      badge.hidden = !card;
      if (!card) return;
      if (badge.textContent !== card.id) {
        badge.textContent = card.id;
        badge.setAttribute('aria-label', card.description);
        badge.style.color = card.color;
        body.style.setProperty('--contact-ink', card.color);
      }
      for (const [i, field] of card.fields.entries()) {
        if (!lines[i]) {
          const row = document.createElement('div');
          const label = document.createElement('dt');
          const value = document.createElement('dd');
          row.append(label, value);
          list.append(row);
          lines.push({ row, label, value });
        }
        const { row, label, value } = lines[i];
        row.classList.toggle('contact-wide', !!field.wide);
        row.classList.toggle('contact-iff', field.label === 'NAME');
        row.classList.toggle('contact-stale', !!field.stale);
        if (label.textContent !== field.label) label.textContent = field.label;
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
      while (lines.length > card.fields.length) lines.pop()!.row.remove();
    },
  };
}
