import { FACTIONS, type IffReply } from '../sim/ship/registry';
import type { TrackView } from '../sim/ship/view';

export interface ContactIdentity {
  compact: string;
  full: string;
  description: string;
  stale: boolean;
  conflict: boolean;
}

/** Shared observed identity and its evidence for the plot, list and contact cards. */
export function contactIdentity(track: Pick<TrackView, 'iff' | 'lastIff' | 'hull' | 'hullSure'>): ContactIdentity | null {
  const label = (reply: IffReply, marker = '') => {
    const compact = reply.pennant + marker;
    return { compact, full: `${compact} ${reply.name}` };
  };
  if (track.iff) {
    const signed = label(track.iff);
    return { ...signed, description: `Current IFF · ${signed.full}`, stale: false, conflict: false };
  }
  if (track.lastIff) {
    const remembered = label(track.lastIff, '*');
    if (track.hull && (track.hull.side !== track.lastIff.side || track.hull.pennant !== track.lastIff.pennant)) {
      // A firm posterior can still contradict signed memory. Show that conflict without changing either claim.
      const inferred = label(track.hull, '?');
      const compact = `${remembered.compact} / ${inferred.compact}`;
      return { compact, full: `${compact} · ${track.lastIff.name} / ${track.hull.name}`,
        description: `Identity conflict · Last IFF: ${remembered.full} (${FACTIONS[track.lastIff.side].name}) · Fingerprint (${track.hullSure ? 'firm' : 'uncertain'}): ${inferred.full} (${FACTIONS[track.hull.side].name})`,
        stale: false, conflict: true };
    }
    return { ...remembered, description: `Last IFF, no current reply · ${remembered.full}`, stale: true, conflict: false };
  }
  if (track.hull) {
    const inferred = label(track.hull, track.hullSure ? '' : '?');
    return { ...inferred, description: `Fingerprint (${track.hullSure ? 'firm' : 'uncertain'}) · ${inferred.full}`,
      stale: false, conflict: false };
  }
  return null;
}
