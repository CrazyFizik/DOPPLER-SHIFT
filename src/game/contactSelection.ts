import { bearingEngageable, type TorpedoType } from '../sim/weapons/torpedoBlueprints';
import type { ShipView, TrackView } from '../sim/ship/view';
import type { Vec2 } from '../sim/vec';
import { eTrackMode, eTrackSource, eTrackStatus } from '../sim/sensors/enums';

/**
 * Track numbers, own launch numbers and charted bases (sectorMap.ts, by id) are separate
 * namespaces on the bridge.
 */
export type ContactSelection = { kind: 'track' | 'ownTorpedo' | 'base'; number: number; reference?: number } | null;

/** A first range plot remains an anonymous dot. Even a first passive bearing is drawn as a ray. */
export function inspectableTrack(track: TrackView): boolean {
  return track.status !== eTrackStatus.Tentative || track.pos === null;
}

/** LOST records stay in the table, but have no symbol or bearing to hit-test on either plot. */
export function plottableTrack(track: Pick<TrackView, 'status'>): boolean {
  return track.status !== eTrackStatus.Lost;
}

/** PCL measures a bistatic projection, not receiver radial speed; respect the view's availability. */
export function hasRadialEstimate(track: Pick<TrackView, 'mode' | 'pos' | 'sources' | 'radialAvailable'>): boolean {
  return track.mode !== eTrackMode.Datum && track.mode !== eTrackMode.Lost
    && (track.radialAvailable ?? (track.sources.includes(eTrackSource.Radar) || track.sources.includes(eTrackSource.Esm)));
}

export function visibleSelection(view: ShipView, selected: ContactSelection): ContactSelection {
  if (!selected) return null;
  // A charted base is always there.
  if (selected.kind === 'base') return selected;
  if (selected.kind === 'ownTorpedo') return view.torpedoes.some(torpedo => torpedo.launchNumber === selected.number) ? selected : null;
  const reference = selected.reference === undefined ? undefined
    : view.trackAliases?.get(selected.reference) ?? selected.reference;
  const track = view.tracks.find(candidate => reference === undefined
    ? candidate.number === selected.number : candidate.reference === reference);
  if (!track || !inspectableTrack(track)) return null;
  return track.reference === undefined ? { kind: 'track', number: track.number }
    : { kind: 'track', number: track.number, reference: track.reference };
}

/** Both displays hit-test the same symbols, with their own pixel scale. */
export function pickContact(view: ShipView, point: Vec2, radiusKm: number): ContactSelection {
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
  if (nearest) return nearest;
  // Inspect the centre of a drawn bearing beyond the crowded origin. A click supplies no range.
  // Bearings are drawn from our ship as it is now (render/tracks.ts).
  const own = view.own.pos;
  const offLine = (bearing: number, reach = Infinity) => {
    const dx = point.x - own.x;
    const dy = point.y - own.y;
    const x = Math.cos(bearing);
    const y = Math.sin(bearing);
    const along = dx * x + dy * y;
    return along < 2 * radiusKm || along > reach ? Infinity : Math.abs(dx * y - dy * x);
  };
  let closestLine = radiusKm / 2;
  for (const track of view.tracks) {
    // A bearing-only track draws a line to the edge of the plot; a PSV contact (held by a bearing)
    // a line from our ship to its symbol: both select their contact.
    if (!plottableTrack(track) || !inspectableTrack(track) || (track.pos && track.mode !== eTrackMode.Passive)) continue;
    const distance = track.pos
      ? offLine(Math.atan2(track.pos.y - own.y, track.pos.x - own.x), Math.hypot(track.pos.x - own.x, track.pos.y - own.y))
      : offLine(track.bearing);
    if (distance < closestLine) {
      closestLine = distance;
      nearest = { kind: 'track', number: track.number };
    }
  }
  if (nearest) return nearest;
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
 * Why a round cannot leave its tube, for SALVO and for each tube key. Target checks first (a held
 * track, not ours or neutral, a range or, for a torpedo without a datalink, a transmitter), then
 * each tube: its type must be able to engage this contact (the simulation checks the same at
 * launch, resolveWeapons).
 */
export function weaponControls(view: ShipView, selected: ContactSelection) {
  selected = visibleSelection(view, selected);
  const track = selected?.kind === 'track' ? view.tracks.find(t => t.number === selected.number) : undefined;
  let reason = '';
  if (view.weapons.destroyed) reason = 'Ship offline';
  else if (selected?.kind === 'ownTorpedo') reason = 'Own torpedo';
  else if (!track) reason = 'Select a track';
  else if (track.status === eTrackStatus.Lost) reason = 'Track lost';
  // A coasting contact (DR, DATUM) is a remembered estimate: no sensor holds it to guide a torpedo.
  else if (track.status === eTrackStatus.Coasting) reason = 'Dead reckoning · no sensor holds it';
  // A bearing-only contact is sent a round down the bearing on its own seeker: only an ARM, which
  // homes on the transmitter or the plume; a FAST has no seeker for a bearing.
  else if (!track.pos && !track.sources.includes(eTrackSource.Esm) && !track.sources.includes(eTrackSource.Infrared)) reason = 'No range · no bearing to follow';
  else if (track.status === eTrackStatus.Tentative) reason = 'Select a track';
  else if (track.mode === eTrackMode.Datum) reason = 'Datum: contact lost, only where it was';

  // Weapons are free: a friendly or civilian contact can be fired on (the sector fines it).
  let fireReason = reason;
  if (!fireReason && view.weapons.bayEffectiveness <= 0) fireReason = 'Weapon bay offline';
  if (!fireReason && view.weapons.magazine === 0) fireReason = 'Magazine empty';
  // Per tube: can the type in it (or the one its loader brings) engage this contact?
  const w = view.weapons;
  const engages = (type: TorpedoType | null) => type !== null && !!track && (track.pos !== null || bearingEngageable(type, track.sources));
  const tubeEngages = w.tubeLoads.map((load, i) => !fireReason && engages(load ?? w.tubeLoaders[i]));
  const tubeFires = w.tubeLoads.map((load, i) => tubeEngages[i] && load !== null && w.tubeReadyIn[i] <= 0 && !w.destroyed);
  const readyForTarget = tubeFires.filter(Boolean).length;
  const salvoAllowed = !fireReason && tubeEngages.some(Boolean);
  if (!fireReason && !salvoAllowed) fireReason = track && !track.pos ? 'No range · bearing only: load ARM' : 'No tube can engage this contact';
  // With none ready, say whether a load is coming.
  const loading = w.tubeLoads.some((load) => load !== null) || w.tubeLoaders.some((type) => w.stores[type] > 0);
  if (!fireReason && readyForTarget === 0) fireReason = loading ? 'Tubes reloading' : 'Nothing to load: set a loader';
  // A tube whose round has no channel to the selected contact (a FAST on an ESM bearing): lit
  // yellow on WPN and NAV, and it does not fire.
  const tubeNoChannel = w.tubeLoads.map((load, i) => !reason && !!track && view.weapons.bayEffectiveness > 0 && !engages(load ?? w.tubeLoaders[i]));
  return { fireReason, salvoAllowed, tubeEngages, tubeFires, readyForTarget, tubeNoChannel };
}
