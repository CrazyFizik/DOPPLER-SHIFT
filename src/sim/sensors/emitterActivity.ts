import { eEmitterKind, eTrackSource } from './enums';
import { SENSOR_TUNING } from './tuning';

interface EmitterHistory {
  emitter?: eEmitterKind;
  emitterSeen?: Partial<Record<eEmitterKind, number>>;
  emitters?: readonly { kind: eEmitterKind; heard: number }[];
  sourceSeen?: Partial<Record<eTrackSource, number>>;
}

/** Measured activity per kind, independent of whether the receiver resolved its parameters. */
export function emitterKindsSince(track: EmitterHistory, since: number): eEmitterKind[] {
  const kinds = new Set<eEmitterKind>();
  for (const [kind, heard] of Object.entries(track.emitterSeen ?? {}) as [eEmitterKind, number][]) {
    if (heard >= since) kinds.add(kind);
  }
  for (const emitter of track.emitters ?? []) if (emitter.heard >= since) kinds.add(emitter.kind);
  // Older hand-built tracks may only record the primary kind and its ESM look time.
  if (!track.emitterSeen && !track.emitters?.length && track.emitter !== undefined
    && (track.sourceSeen?.[eTrackSource.Esm] ?? -Infinity) >= since) kinds.add(track.emitter);
  return [...kinds];
}

/** A missed receiver look is tolerated; recognition memory does not imply a live transmitter. */
export function activeEmitters(track: EmitterHistory, time: number): eEmitterKind[] {
  return emitterKindsSince(track, time - 2 * SENSOR_TUNING.esm.update_s);
}

export function isDeliberateEmitter(kind: eEmitterKind): boolean {
  return kind === eEmitterKind.Radar || kind === eEmitterKind.FireControl || kind === eEmitterKind.Jammer;
}
