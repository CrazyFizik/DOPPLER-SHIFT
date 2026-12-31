/**
 * The bridge shows what the ship and its net report. The world itself and the referee's counters stay
 * behind this list. A new entry needs a reason: see who may read the truth and why.
 */
import { expect, test } from 'vitest';

const SOURCES = import.meta.glob(['../src/ui/**/*.ts', '../src/render/**/*.ts', '../src/audio/**/*.ts', '../src/input/**/*.ts', '../src/main.ts'],
    { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

function readers(pattern: RegExp): string[]
{
    return Object.entries(SOURCES).filter(([, text]) => text.split(/\r?\n/)
        .some(line => !/^\s*(\/\/|\*|\/\*)/.test(line) && pattern.test(line))).map(([name]) => name).sort();
}

test('the sources are found', () =>
{
    expect(Object.keys(SOURCES).length).toBeGreaterThan(40);
});

test('only the developer overlay reads the ships, the rounds or the object behind a track', () =>
{
    expect(readers(/\bencounter\.(ships|torpedoes|blasts|environment\.objects)\b|\bRecordByKey\b|\bFindShip\b|\btrack\.key\b/))
        .toEqual(['../src/render/truth.ts']);
});

test('score, kills and losses wait for the end of the run', () =>
{
    expect(readers(/\brun\.(score|kills|civiliansLost|collateralHits)\b/)).toEqual(['../src/ui/runOverlay.ts']);
});
