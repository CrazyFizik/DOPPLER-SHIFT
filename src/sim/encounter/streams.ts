import { createRng } from '../rng';
import { eStreamPurpose } from '../enums';
import type { Encounter } from './Encounter';

/** Fixed stream IDs keep existing seeds stable. */
const STREAM_ID: Record<eStreamPurpose, number> = {
  [eStreamPurpose.Radar]: 1,
  [eStreamPurpose.FireControl]: 2,
  [eStreamPurpose.Passive]: 3,
  [eStreamPurpose.Esm]: 4,
  [eStreamPurpose.Ir]: 5,
  [eStreamPurpose.Tracker]: 6,
  [eStreamPurpose.Ai]: 7,
  [eStreamPurpose.Ew]: 8,
  [eStreamPurpose.Weapons]: 9,
  [eStreamPurpose.Damage]: 10,
  [eStreamPurpose.Faults]: 11,
  [eStreamPurpose.Fuse]: 12,
  [eStreamPurpose.Events]: 13,
  [eStreamPurpose.Crew]: 14,
  [eStreamPurpose.Ghost]: 15,
  [eStreamPurpose.Display]: 16,
  [eStreamPurpose.Identification]: 18,
  [eStreamPurpose.Cmee]: 19,
};

/** A 32-bit integer mix (the murmur3 finaliser), for deriving stream seeds. */
function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The random stream of one (vessel, purpose) pair, derived from the encounter seed. */
export function streamFor(encounter: Encounter, vesselId: number, purpose: eStreamPurpose): () => number {
  const key = `${vesselId}:${purpose}`;
  let stream = encounter.streams.get(key);
  if (!stream) {
    const seed = mix(mix(mix(encounter.seed) ^ (vesselId + 1)) ^ STREAM_ID[purpose]);
    stream = createRng(seed);
    encounter.streams.set(key, stream);
  }
  return stream;
}

/** Vessel IDs are never recycled. A completed round no longer needs its private damage stream. */
export function retireRoundStream(encounter: Encounter, id: number): void {
  encounter.streams.delete(`${id}:${eStreamPurpose.Damage}`);
}
