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

type Readout = IContactField;

/** The card with nothing selected: a contact's rows, every value blank. Every card has as many rows. */
export const NAV_BLANK_CARD: Readout[] = ['NAME', 'TYP', 'CLS', 'IFF', 'BRG', 'RNG', 'RV', 'CRS', 'SPD', 'LCD'].map(label => ({ label, value: '—' }));
NAV_BLANK_CARD.push(ContactReadout.Channels());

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
    { label: 'NAME', value: base.name.toUpperCase() },
    { label: 'TYPE', value: BASE_KINDS[base.kind] },
    { label: 'SIDE', value: sideNames(base.side).name.toUpperCase() },
    { label: 'BRG', value: bearing(angleOf(offset)) },
    { label: 'RNG', value: kilometres.format(length(offset)) + ' KM' },
    { label: 'SIZE', value: kilometres.format(2 * base.radius_km) + ' KM' },
    // Fleet intelligence: the groups based there and not out on the plot.
    { label: 'BASED', value: base.garrison.length ? `${base.garrison.length} GROUP${base.garrison.length > 1 ? 'S' : ''}, ${ships} SHIPS` : '—' },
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
        { label: 'NAME', value: mark.name.toUpperCase() },
        { label: 'TASK', value: 'SOS / ' + phase },
        { label: 'BRG', value: range > 0 ? bearing(angleOf(offset)) : '—' },
        { label: 'RNG', value: kilometres.format(range) + ' KM' },
        { label: 'RV', value: range > 0 ? radialSpeed(radial) : '—' },
        { label: 'CRS', value: speed > 0 ? bearing(angleOf(mark.vel)) : '—' },
        { label: 'SPD', value: speed.toFixed(2) + ' KM/S' },
    ];
    if (mark.phase !== eTugPhase.Returning)
        fields.push({ label: inbound ? 'ETA' : 'REPAIR', value: mark.remaining.toUpperCase() });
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
      { label: 'TYP', value: 'OWN TORPEDO' },
      { label: 'CLS', value: model.code.toUpperCase() },
      { label: 'BRG', value: bearing(angleOf(offset)) },
      { label: 'RNG', value: kilometres.format(range) + ' KM' },
      // Its range rate from us, as a contact's RV.
      { label: 'RV', value: range > 0 ? radialSpeed((offset.x * relative.x + offset.y * relative.y) / range) : '—' },
      { label: 'TARGET', value: 'T' + String(own.targetTrack).padStart(2, '0') + (own.trackAvailable ? '' : ' LOST') },
      { label: 'FLIGHT', value: Math.floor(own.flightTime) + ' S' },
      { label: 'ΔV', value: ContactReadout.Drive(own) },
      { label: 'PHASE', value: ContactReadout.Flight(own) },
      { label: 'FUSE', value: own.armed ? 'ARMED' : 'SAFE' },
      { label: 'SPD', value: length(own.vel).toFixed(2) + ' KM/S' },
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
    { label: 'NAME', stale: named?.stale ?? false, value: name, title: named?.description },
    { label: 'TYP', ...ContactReadout.TypeLabel(track) },
    { label: 'CLS', ...ContactReadout.ProjectLabel(track) },
    { label: 'IFF', value: symbol.Iff },
    { label: 'BRG', value: reading.Bearing, title: reading.BearingTitle },
    { label: 'RNG', value: reading.DistanceLabel, title: reading.RangeTitle },
  ];
  // Every row stays on the card, a dash while it has no reading.
  fields.push({ label: reading.Radial !== '—' && track.radialEstimated ? 'RV EST' : 'RV', value: reading.RadialLabel });
  // Course and speed; the closest point of approach is a WEAPON station number.
  fields.push({ label: 'CRS', value: reading.Course });
  fields.push({ label: 'SPD', value: reading.SpeedLabel, title: reading.SpeedTitle });
  fields.push({ label: 'LCD', value: ContactReadout.Lifecycle(track) });
  // Sources as a fixed row of lamps: lit when that sensor feeds the track.
  fields.push(ContactReadout.Channels(view, track));
  // The classifier's evidence and the contact's spectrum are WPN material: NAV keeps the ARPA box.
  return { id: symbol.Mark + ' T' + id, description: symbol.Iff + ' contact T' + id, color: symbol.Color, fields };
}
