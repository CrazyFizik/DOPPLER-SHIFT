import { type IffReply } from '../sim/ship/registry';
import { sideNames } from '../sim/factions';
import type { TrackView } from '../sim/ship/view';

export interface ContactIdentity {
  compact: string;
  full: string;
  description: string;
  stale: boolean;
  conflict: boolean;
}

/** Shared observed identity and its evidence for the plot, list and contact cards. */
export function contactIdentity(track: Pick<TrackView, 'iff' | 'lastIff' | 'hull' | 'hullSure' | 'claim' | 'claimStale' | 'inert' | 'wreck' | 'pennantGuess'>): ContactIdentity | null {
  if (track.inert && !track.wreck) return null;
  const label = (reply: IffReply, marker = '') => {
    const compact = reply.pennant + marker;
    return { compact, full: `${compact} ${reply.name}` };
  };
  if (track.iff) {
    const current = label(track.iff);
    const source = track.iff.publicOnly ? 'Open transponder reply' : 'Current IFF';
    return { ...current, description: `${source} / ${current.full}`, stale: false, conflict: false };
  }
  if (track.claim && !track.claimStale) {
    const claim = label(track.claim.reply);
    return { ...claim, description: `Open transponder claim / ${claim.full}`, stale: false, conflict: false };
  }
  const previous = track.claim?.reply ?? track.lastIff;
  if (previous) {
    const source = track.claim ? 'Last transponder claim' : track.lastIff?.publicOnly ? 'Last transponder reply' : 'Last IFF';
    const remembered = label(previous, '*');
    if (track.hull && (track.hull.side !== previous.side || track.hull.pennant !== previous.pennant)) {
      const inferred = label(track.hull, '?');
      const compact = `${remembered.compact} / ${inferred.compact}`;
      return { compact, full: `${compact} / ${previous.name} / ${track.hull.name}`,
        description: `Identity conflict / ${source}: ${remembered.full} (${sideNames(previous.side).name}) / Fingerprint (${track.hullSure ? 'firm' : 'uncertain'}): ${inferred.full} (${sideNames(track.hull.side).name})`,
        stale: false, conflict: true };
    }
    return { ...remembered, description: `${source}, no current reply / ${remembered.full}`, stale: true, conflict: false };
  }
  if (track.hull) {
    const inferred = label(track.hull, track.hullSure ? '' : '?');
    return { ...inferred, description: `Fingerprint (${track.hullSure ? 'firm' : 'uncertain'}) / ${inferred.full}`,
      stale: false, conflict: false };
  }
  if (track.pennantGuess) {
    const compact = track.pennantGuess + '?';
    return { compact, full: compact, description: `FCR track estimate / ${compact}`, stale: false, conflict: false };
  }
  return null;
}
