/**
 * The truth firewall (sensor-model §5.1): a track's `key` names the object behind it, and only
 * tests, the sector's referee and the dev TRUTH overlay may read it. The simulation finds objects
 * by what its sensors measure: bearings, gates, the LOCK's beam, the plots a track took.
 */
import { expect, test } from 'vitest';

/** Every simulation source, as text. */
const SOURCES = import.meta.glob('../../../src/sim/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
/** The tracker keeps the tag up to date (it sets the key, it never decides by it). */
const KEEPER = '../../../src/sim/sensors/tracker.ts';

test('no simulation code reads a track\'s truth tag', () => {
  const reads: string[] = [];
  expect(Object.keys(SOURCES).length).toBeGreaterThan(20);
  for (const [name, text] of Object.entries(SOURCES)) {
    if (name === KEEPER) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      // A DRFM ghost's own key is the false target's id, not a track's tag.
      if (/\bbyKey\b|\.key\b/.test(line.replace(/\bghost\.key\b/g, ''))) reads.push(`${name}:${index + 1}: ${line.trim()}`);
    });
  }
  expect(reads).toEqual([]);
});
