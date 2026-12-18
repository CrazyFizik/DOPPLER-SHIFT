import { expect, test, vi } from 'vitest';
import { KESTREL_BLUEPRINT } from '../../../src/sim/blueprints';
import { crossedInterval, SIM_DT, TICKS_PER_SECOND } from '../../../src/sim/clock';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';

const second = TICKS_PER_SECOND;

function visits(index: number, seconds: number, ticks: readonly number[]) {
    let before = 0;
    const result: number[] = [];
    for (const step of ticks) {
        const after = before + step;
        if (crossedInterval(before, after, seconds, index)) result.push(after);
        before = after;
    }
    return result;
}

test('each observer keeps its revisit while the fine clock spreads a crowded second', () => {
    const fine = Array(3 * second).fill(1);
    const first = Array.from({ length: 40 }, (_, index) => {
        const [a, b, c, ...more] = visits(index, 1, fine);
        expect([b - a, c - b, ...more]).toEqual([second, second]);
        expect(visits(index, 1, [second, second, second])).toEqual([second, 2 * second, 3 * second]);
        return a;
    });
    expect(first[0]).toBe(second);
    expect(new Set(first.slice(0, 32)).size).toBe(32);
    expect(Math.max(...first.map(t => first.filter(v => t === v).length))).toBeLessThanOrEqual(2);
});

test('changing steps counts the same visits through each boundary, including a slower channel', () => {
    const mixed = [...Array(23).fill(1), second, second, ...Array(second - 23).fill(1), second];
    for (const seconds of [1, 2]) {
        for (const index of [0, 1, 2, 3, 16, 37, 1002]) {
            const fine = visits(index, seconds, Array(4 * second).fill(1));
            const due = visits(index, seconds, mixed);
            let end = 0;
            for (const step of mixed) {
                end += step;
                expect(due.filter(t => t <= end)).toHaveLength(fine.filter(t => t <= end).length);
            }
        }
    }
});

function schedule(ids: number[], reverse: boolean) {
    const ships = ids.map(id => {
        const ship = createSpaceShip(id, { side: eSide.Neutral, hullNumber: id, blueprint: KESTREL_BLUEPRINT }, new PlayerHelm());
        ship.helm.s.pos = { x: id * 1000, y: 0 };
        return ship;
    });
    const watches = ships.map(ship => vi.spyOn(ship.units.avionics.cms, 'Update'));
    const encounter = createEncounter(7, ships, emptyEnvironment());
    encounter.reverseSensing = reverse;
    for (let tick = 0; tick < second; tick++) stepEncounter(encounter, SIM_DT);
    return watches.map(watch => {
        const calls = watch.mock.calls.map(([context]) => context);
        const esm = calls.filter(c => c.SampleEsm);
        expect(esm).toHaveLength(1);
        const ir = calls.filter(c => c.SampleIr);
        expect(ir).toHaveLength(1);
        expect(ir[0]).toBe(esm[0]);
        const tick = calls.indexOf(esm[0]) + 1;
        watch.mockRestore();
        return tick;
    });
}

test('adding a ship and reversing the encounter leave the other ships on their original ticks', () => {
    const normal = schedule([1, 3, 4], false);
    expect(normal[0]).toBe(second);
    expect(new Set(normal).size).toBe(3);
    const [player, , third, fourth] = schedule([1, 2, 3, 4], true);
    expect([player, third, fourth]).toEqual(normal);
});
