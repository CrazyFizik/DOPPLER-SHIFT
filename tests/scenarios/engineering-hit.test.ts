import { expect, test } from 'vitest';
import { combatFeedback } from '../../src/game/combatFeedback';
import { createCeresRun, stepSectorRun } from '../../src/game/sector';
import { eStreamPurpose } from '../../src/sim/enums';
import { eSection, eSide } from '../../src/sim/ship/enums';
import { BridgeReportQueue } from '../../src/ui/BridgeReportQueue';
import { sectionDetails, stateLabel } from '../../src/ui/equipmentCard';
import { placedRound } from '../fixtures/weapons';

test('Ceres distinguishes frame hits from local failures in ENG and the combat log', () =>
{
    const run = createCeresRun(undefined, 2_338_312_985);
    const { encounter, player } = run.duel;
    const owner = encounter.ships.find(ship => ship.identity.side === eSide.Red)!;
    const { flight, hull, weapons } = player.units;
    const mid = () => Object.fromEntries(sectionDetails(player, eSection.Midships).readings);
    const reports = () => combatFeedback(encounter, player.id).filter(line => line.kind === 'casualty');

    // An armed round crosses perpendicular to the burst bearing at half a second.
    function pass(bearing: number, distanceKm: number): void
    {
        const { heading, pos, vel } = player.helm.s;
        const x = Math.cos(heading + bearing);
        const y = Math.sin(heading + bearing);
        const speed = 7; // S1 SARH reference impact speed, preserving the calibrated hit sequence.
        placedRound(encounter, owner.id, {
            x: pos.x + x * distanceKm + y * speed / 2,
            y: pos.y + y * distanceKm - x * speed / 2,
        }, 0, { armed: true, vel: { x: vel.x - y * speed, y: vel.y + x * speed } });
        stepSectorRun(run);
    }

    // Fresh sections hold 370 / 460 / 370.
    // Fix the warm-up hits independently of the number of installations in each section.
    encounter.streams.set(`${player.id}:${eStreamPurpose.Damage}`, () => 0.75);
    const beam = Math.PI / 2;
    pass(0, 5 * Math.SQRT2);
    pass(Math.PI, 15); // Inside the 20 km CPA gate, one ninth of the reference damage.
    for (const distance of [5, 5, 5.06]) pass(beam, distance);
    expect(Math.ceil(hull.structure.sections[eSection.Bow]!)).toBe(320);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(179);
    expect(Math.ceil(hull.structure.sections[eSection.Stern]!)).toBe(359);
    expect(mid()).toMatchObject({ FAILURE: 0, DAMAGED: 0, ACTIVE: 0, 'NEXT SYS': '—' });
    expect(reports()).toHaveLength(0);

    // Exercise the report sequence independently of the sector seed. Each pass
    // draws the minimum frame share, then RCS, tank, bay, PDS and CMEE, then work.
    // At these exposures 0.1 gives an ordinary fault and 0.9 clears the roll.
    const draws = [
        0, 0.9, 0.1, 0.9, 0.1, 0.9, 0.75, 0.25,
        0, 0.1, 0.9, 0.1, 0.1, 0.9, 0.5, 0.5, 0.5,
        0, 0.9, 0.9, 0.9, 0.9, 0.9,
    ];
    encounter.streams.set(`${player.id}:${eStreamPurpose.Damage}`, () =>
    {
        const draw = draws.shift();
        if (draw === undefined) throw new Error('Unexpected damage draw');
        return draw;
    });
    pass(beam, 5);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(140);
    expect(stateLabel(flight.tank, player.units)).toBe('FAILURE');
    expect(stateLabel(weapons.pds, player.units)).toBe('FAILURE');
    expect(mid()).toMatchObject({ FAILURE: 2, DAMAGED: 0, ACTIVE: 2, 'NEXT SYS': 'PDS' });
    expect(reports().map(line => line.text)).toEqual(['FUEL FAILURE', 'PDS FAILURE']);
    const work = weapons.pds.repair_s;

    pass(beam, 5);
    // The PDS is struck again during its repair: more work, no second report.
    expect(weapons.pds.repair_s).toBeGreaterThan(work);
    expect(stateLabel(flight.rcs, player.units)).toBe('FAILURE');
    expect(mid()).toMatchObject({ FAILURE: 4, DAMAGED: 0, ACTIVE: 4 });
    const changes = ['FUEL FAILURE', 'PDS FAILURE', 'RCS FAILURE', 'BAY FAILURE'];
    expect(reports().map(line => line.text)).toEqual(changes);

    pass(beam, 5);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(86);
    expect(draws).toHaveLength(0);
    expect(reports()).toHaveLength(4);

    // A single high-warp frame delivers the whole burst, ending with a hull-only report.
    const log = combatFeedback(encounter, player.id);
    expect(log.at(-1)?.kind).toBe('damage');
    const queue = new BridgeReportQueue();
  const banner = (entries: Parameters<BridgeReportQueue['Update']>[0], now: number) => queue.Update(entries, now);
    expect(changes.map((_, i) => banner(log, i * 2000)?.text)).toEqual(changes);
});
