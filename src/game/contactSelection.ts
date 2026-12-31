import { TorpedoCatalogue } from '../sim/weapons/catalog/TorpedoCatalogue';
import { eLaunchLock, eLaunchReason } from '../sim/weapons/enums';
import { LaunchChannel } from '../sim/weapons/control/LaunchChannel';
import { Pursuit } from '../sim/ai/Pursuit';
import { ContactQueries } from '../sim/sensors/picture/ContactQueries';
import type { ShipView, TrackView } from '../sim/ship/view';
import type { Order } from '../sim/ship/spaceShip';
import type { Vec2 } from '../sim/vec';
import { BearingInk } from './BearingInk';
import type { ITugMark } from './sector';
import { eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';

/**
 * Sensor tracks, own rounds, charted bases and the fleet's rescue ship report have separate
 * identities. A reported position cannot supply an onboard weapons solution.
 */
export type ContactSelection = { kind: 'track' | 'ownTorpedo' | 'base' | 'tug'; number: number; reference?: number } | null;

/** A first range plot remains an anonymous dot. Even a first passive bearing is drawn as a ray. */
export function inspectableTrack(track: TrackView): boolean {
  return track.status !== eTrackStatus.Tentative || track.pos === null;
}

/** Live plots and saved historical lines have separate visibility rules. */
export function plottableTrack(track: Pick<TrackView, 'status'>): boolean {
  return track.status !== eTrackStatus.Lost;
}

/** PCL measures a bistatic projection, not receiver radial speed; respect the view's availability. */
export function hasRadialEstimate(track: Pick<TrackView, 'mode' | 'pos' | 'sources' | 'radialAvailable'>): boolean {
  return track.mode !== eTrackMode.Datum && track.mode !== eTrackMode.Lost
    && (track.radialAvailable ?? (track.sources.includes(eTrackSource.Radar) || track.sources.includes(eTrackSource.Esm)));
}

/** The selected contact as shown now. While another one hides it, that one stands for it, and the choice is remembered. */
export function visibleSelection(view: ShipView, selected: ContactSelection, tug: ITugMark | null = null): ContactSelection {
  if (!selected) return null;
  if (selected.kind === 'tug') return tug?.id === selected.number ? selected : null;
  // A charted base is always there.
  if (selected.kind === 'base') return selected;
  if (selected.kind === 'ownTorpedo') return view.torpedoes.some(torpedo => torpedo.launchNumber === selected.number) ? selected : null;
  const { reference } = selected;
  const displayed = reference === undefined ? undefined : ContactQueries.DisplayedReference(reference, view.bearingOwners);
  const track = view.tracks.find(candidate => reference === undefined
    ? candidate.number === selected.number : candidate.reference === displayed);
  if (!track || !inspectableTrack(track)) return null;
  return track.reference === undefined ? { kind: 'track', number: track.number }
    : { kind: 'track', number: track.number, reference: reference ?? track.reference };
}

/** Both displays hit-test the same symbols, with their own pixel scale. */
export function pickContact(view: ShipView, point: Vec2, radiusKm: number, selected: ContactSelection = null,
  tug: ITugMark | null = null): ContactSelection {
  let nearest: ContactSelection = null;
  let best = radiusKm;
  function consider(pos: Vec2, kind: 'track' | 'ownTorpedo', number: number): void {
    const distance = Math.hypot(pos.x - point.x, pos.y - point.y);
    if (distance <= best) {
      best = distance;
      nearest = { kind, number };
    }
  }
  for (const track of view.tracks) {
    if (track.pos && plottableTrack(track) && inspectableTrack(track)) consider(track.pos, 'track', track.number);
  }
  // Arrowheads are drawn over tracks, so they win a tie at the same screen position.
  for (const torpedo of view.torpedoes) consider(torpedo.pos, 'ownTorpedo', torpedo.launchNumber);
  // A ranged symbol wins a tie. On NAV the fleet mark wins over a passing bearing line.
  if (tug && Math.hypot(tug.pos.x - point.x, tug.pos.y - point.y) < best) return { kind: 'tug', number: tug.id };
  if (nearest) return nearest;
  // Inspect the centre of a drawn bearing beyond the crowded origin. A click supplies no range.
  // Only live bearings move with our ship. Historical lines start at the saved observation.
  const own = view.own.pos;
  if (Math.hypot(point.x - own.x, point.y - own.y) < 2 * radiusKm) return null;
  const offLine = (bearing: number, origin = own) => {
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    const x = Math.cos(bearing);
    const y = Math.sin(bearing);
    const along = dx * x + dy * y;
    return along < 0 ? Infinity : Math.abs(dx * y - dy * x);
  };
  const lines: { number: number; distance: number; history: boolean }[] = [];
  for (const track of view.tracks) {
    // A bearing-only track draws a line to the edge of the plot, and the line selects it.
    if (!inspectableTrack(track) || track.pos) continue;
    const history = BearingInk.History(track) > 0;
    if (!history && (!plottableTrack(track) || BearingInk.Live(track) <= 0)) continue;
    const distance = history ? offLine(track.bearing, track.origin) : offLine(track.bearing);
    if (distance < radiusKm / 2) lines.push({ number: track.number, distance, history });
  }
  if (lines.length) {
    // A second click can reach an older line directly under a live one.
    lines.sort((a, b) => a.distance - b.distance || Number(a.history) - Number(b.history) || a.number - b.number);
    const index = selected?.kind === 'track' ? lines.findIndex(line => line.number === selected.number) : -1;
    return { kind: 'track', number: lines[(index + 1) % lines.length].number };
  }
  // A radar warning bearing (a LOCK or a torpedo seeker on us) is a warning, not a contact: a click
  // on it selects the contact we hold on that bearing, the emitter (ESM) first.
  for (const bearing of [...view.rwr.lockBearings, ...view.rwr.launchBearings, ...view.rwr.seekerBearings]) {
    if (offLine(bearing) >= radiusKm / 2) continue;
    return emitterOnBearing(view, bearing);
  }
  return null;
}

/**
 * The charted base under a click on NAV: the nearest within `radiusKm` of its centre, or of its
 * rim for one drawn larger than the pick radius. Contacts are picked first (pickContact).
 */
export function pickBase(bases: readonly { id: number; pos: Vec2; radius_km: number }[], point: Vec2, radiusKm: number): ContactSelection {
  let nearest: ContactSelection = null;
  let best = Infinity;
  for (const base of bases) {
    const d = Math.hypot(base.pos.x - point.x, base.pos.y - point.y);
    if (d <= Math.max(radiusKm, base.radius_km) && d < best) {
      best = d;
      nearest = { kind: 'base', number: base.id };
    }
  }
  return nearest;
}

/** The held contact on a bearing from our ship, within 3°: one we hear transmitting first, then the nearest in angle. */
export function emitterOnBearing(view: ShipView, bearing: number): ContactSelection {
  const own = view.own.pos;
  let best: { track: TrackView; score: number } | null = null;
  for (const track of view.tracks) {
    if (!plottableTrack(track) || !inspectableTrack(track)) continue;
    const angle = track.pos ? Math.atan2(track.pos.y - own.y, track.pos.x - own.x) : track.bearing;
    const off = Math.abs(Math.atan2(Math.sin(angle - bearing), Math.cos(angle - bearing)));
    if (off > 3 * Math.PI / 180) continue;
    const score = off + (track.sources.includes(eTrackSource.Esm) ? 0 : 1);
    if (!best || score < best.score) best = { track, score };
  }
  return best ? { kind: 'track', number: best.track.number } : null;
}

/** A bearing alone cannot define the approach point. Do not retarget a reused track number. */
export function canPursue(view: ShipView, selected: ContactSelection): boolean {
  if (selected?.kind !== 'track') return false;
  const track = view.tracks.find(candidate => candidate.number === selected.number);
  return Pursuit.HasFix(track)
    && (selected.reference === undefined || selected.reference === track.reference);
}

/** Fire control follows the selected ranged track independently of the navigation radar. */
export function selectedRadarTrack(view: ShipView, selected: ContactSelection): number | null {
  selected = visibleSelection(view, selected);
  if (!view.radar.fireControlAvailable || !view.radar.fireControlOn || selected?.kind !== 'track') return null;
  const track = view.tracks.find(t => t.number === selected.number);
  if (!track?.pos || (track.status !== eTrackStatus.Confirmed && track.status !== eTrackStatus.Coasting)) return null;
  // Production views share the simulation's time-aware estimate; legacy fixtures have only a point.
  if (track.fireControlEligible !== undefined) return track.fireControlEligible ? track.number : null;
  // The fire-control radar locks nothing beyond its own range.
  const own = view.own.pos;
  return Math.hypot(track.pos.x - own.x, track.pos.y - own.y) <= view.radar.fireControlRange_km ? track.number : null;
}

/**
 * The order the bridge submits before advancing the next batch of simulation ticks. The lock stays on
 * the selected contact even while a stronger echo has drawn the beam away: the bridge does not know.
 */
export function radarSelectionOrder(view: ShipView, selected: ContactSelection): Extract<Order, { kind: 'lock' }> | null {
  const track = selectedRadarTrack(view, selected);
  if (track === view.lock) return null;
  if (track === null) return { kind: 'lock', track };
  return { kind: 'lock', track, reference: view.tracks.find(row => row.number === track)?.reference };
}

/** The same decision drives the individual key and a salvo with a single shared inhibit. */
export const launchReadout: Readonly<Record<eLaunchReason, { code: string; detail: string }>> = {
  [eLaunchReason.Ready]: { code: 'RDY', detail: 'Ready to launch' },
  [eLaunchReason.NoContact]: { code: 'NO TRK', detail: 'No eligible contact for this round' },
  [eLaunchReason.NoCommand]: { code: 'NO CMS', detail: 'Combat management system offline' },
  [eLaunchReason.NoRange]: { code: 'NO RNG', detail: 'This round needs a target position' },
  [eLaunchReason.NoSolution]: { code: 'NO LCK', detail: 'Fire control must lock the selected contact' },
};

/** Fire control had its full run of looks at the contact and still holds nothing. NO LCK stays for a lock still being built. */
const acquisitionFailed = { code: 'NO ACQ', detail: 'Fire control cannot acquire the selected contact' };

/** The two bridge panels and their hotkeys read one snapshot, including the selected lifetime. */
export function weaponControls(view: ShipView, selected: ContactSelection) {
  selected = visibleSelection(view, selected);
  const track = selected?.kind === 'track' ? view.tracks.find(t => t.number === selected.number) : undefined;
  const w = view.weapons;
  const failed = !!track && view.lock === track.number && view.radar.acquisitionFailed === true;
  const inhibit = (reason: eLaunchReason) => reason === eLaunchReason.NoSolution && failed ? acquisitionFailed : launchReadout[reason];
  const locked = !!track && view.lock === track.number && view.radar.fireControlReady;

  let state = 'NO TARGET';
  let fireReason = '';
  if (view.shipStatus.destroyed || w.bayEffectiveness <= 0) {
    state = 'OFFLINE';
    fireReason = view.shipStatus.destroyed ? 'Ship offline' : 'Weapon bay offline';
  } else if (w.salvo) {
    state = 'SALVO ACTIVE';
    fireReason = 'Salvo in progress';
  } else if (w.magazine === 0) {
    state = 'EMPTY';
    fireReason = 'Magazine empty';
  } else if (!track) {
    fireReason = selected?.kind === 'ownTorpedo' ? 'Own torpedo' : 'Select a track';
  } else if (!LaunchChannel.CanDesignate(track)) {
    const lost = LaunchChannel.IsLost(track);
    state = lost ? 'TRACK UNAVAILABLE' : 'NO CHANNEL';
    fireReason = lost ? 'Track lost' : 'No range or bearing available';
  }

  // Distinguish a compatible load still being prepared from an empty slot.
  const tubeEngages: boolean[] = [];
  const tubeFires: boolean[] = [];
  const channelReasons: eLaunchReason[] = [];
  const tubeNoChannel: boolean[] = [];
  let readyForTarget = 0;
  let loading = false;
  for (const [i, load] of w.tubeLoads.entries()) {
    const type = load ?? w.tubeLoaders[i];
    const present = load !== null || w.stores[type] > 0;
    const spec = TorpedoCatalogue.Get(type, w.tubeSize);
    const decision = track && LaunchChannel.Evaluate(spec, track, locked ? eLaunchLock.Held : eLaunchLock.None, view.cmsAvailable);
    channelReasons.push(decision?.reason ?? eLaunchReason.NoContact);
    const channel = decision?.canRelease ?? false;
    const compatible = !fireReason && !w.tubeQueued[i] && present && channel;
    const ready = compatible && load !== null && w.tubeReadyIn[i] <= 0;
    tubeNoChannel.push(!!track && present && !channel);
    tubeEngages.push(compatible);
    tubeFires.push(ready);
    if (ready) readyForTarget++;
    else if (compatible) loading = true;
  }
  const salvoAllowed = readyForTarget > 0;
  if (salvoAllowed) state = 'TARGET READY';
  else if (!fireReason && w.tubeQueued.some(Boolean)) {
    state = 'QUEUED';
    fireReason = 'Waiting for launch interval';
  } else if (loading) {
    state = 'LOADING';
    fireReason = 'Tubes reloading';
  } else if (!fireReason && track) {
    const blocked = channelReasons.filter((_, i) => tubeNoChannel[i]);
    if (!blocked.length) {
      state = 'EMPTY';
      fireReason = 'Nothing to load';
    } else if (!blocked.every(reason => reason === blocked[0])) {
      state = 'NO CHANNEL';
      fireReason = 'Check the guidance requirement on each tube';
    } else if (blocked[0] === eLaunchReason.NoContact && !LaunchChannel.Confirmed(track)) {
      state = track.status === eTrackStatus.Tentative ? 'UNCONFIRMED' : 'TRACK UNAVAILABLE';
      if (track.status === eTrackStatus.Tentative) fireReason = 'No confirmed contact';
      else if (LaunchChannel.IsLost(track)) fireReason = 'Track lost';
      else if (track.mode === eTrackMode.Datum) fireReason = 'Historical position only';
      else if (track.mode === eTrackMode.DeadReckoning) fireReason = 'Dead reckoning / no sensor holds it';
      else fireReason = 'No confirmed contact';
    } else {
      const reason = inhibit(blocked[0]);
      state = reason.code;
      fireReason = reason.detail;
    }
  }
  const target = selected?.kind === 'track' ? selected : null;
  return { target, fireReason, salvoAllowed, channelReasons, inhibits: channelReasons.map(inhibit), tubeEngages, tubeFires, readyForTarget, tubeNoChannel,
    loading, state };
}

/** Preserve the selected lifetime, including a member whose number is temporarily borrowed. */
export function tubeOrder(view: ShipView, selected: ContactSelection, tube: number): Extract<Order, { kind: 'launch' }> | null {
  const { target, tubeFires } = weaponControls(view, selected);
  if (!target || !tubeFires[tube]) return null;
  return { kind: 'launch', track: target.number, reference: target.reference, tube };
}

/** Capture the enabled keys now. Orders can wait for a game tick after the click. */
export function salvoOrder(view: ShipView, selected: ContactSelection): Extract<Order, { kind: 'salvo' }> | null {
  const { target, salvoAllowed, tubeFires } = weaponControls(view, selected);
  return target && salvoAllowed ? { kind: 'salvo', track: target.number, reference: target.reference, ready: tubeFires } : null;
}
