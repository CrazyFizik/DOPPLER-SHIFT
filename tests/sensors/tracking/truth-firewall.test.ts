/**
 * The truth firewall: a track's `key` names the object behind it, and only
 * tests, the sector's referee and the dev TRUTH overlay may read it. The simulation finds objects
 * by what its sensors measure: bearings, gates, the LOCK's beam, the plots a track took.
 */
import { expect, test } from 'vitest';

/** Every simulation source, as text. */
const SOURCES = import.meta.glob('../../../src/sim/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
// The contact owns its private source attribution.
const PICTURE = '../../../src/sim/sensors/picture/';
const KEEPERS = new Set([`${PICTURE}Contact.ts`]);
/** The contact layer: the picture and its contracts. */
const LAYER = [PICTURE];

test('no simulation code reads a track\'s truth tag', () => {
  const reads: string[] = [];
  expect(Object.keys(SOURCES).length).toBeGreaterThan(20);
  for (const [name, text] of Object.entries(SOURCES)) {
    if (KEEPERS.has(name)) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      // A DRFM ghost's own key is the false target's id, not a track's tag.
      if (/\bbyKey\b|\.key\b/.test(line.replace(/\bghost\.key\b/g, ''))) reads.push(`${name}:${index + 1}: ${line.trim()}`);
    });
  }
  expect(reads).toEqual([]);
});

test('only the contact layer associates a measured echo with a track', () => {
  const reads: string[] = [];
  for (const [name, text] of Object.entries(SOURCES)) {
    if (LAYER.some((folder) => name.startsWith(folder))) continue;
    text.split(/\r?\n/).forEach((line, index) => {
      if (/\bRecordByKey\b|\.Members\b|\.Lead\b|\bWeightOf\b|\bByReference\b/.test(line)) reads.push(name + ':' + (index + 1) + ': ' + line.trim());
    });
  }
  expect(reads).toEqual([]);
});
