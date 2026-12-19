import { expect, test } from 'vitest';
import { combatFeedback } from '../../src/game/combatFeedback';
import { createCeresRun, stepSectorRun } from '../../src/game/sector';
import { eSection, eSide } from '../../src/sim/ship/enums';
import { createBridgeReport } from '../../src/ui/duelControls';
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
        const speed = 20;
        const round = placedRound(encounter, owner.id, {
            x: pos.x + x * distanceKm + y * speed / 2,
            y: pos.y + y * distanceKm - x * speed / 2,
        }, 0);
        round.vel = { x: vel.x - y * speed, y: vel.y + x * speed };
        round.armed = true;
        stepSectorRun(run);
    }

    const beam = Math.PI / 2;
    pass(0, 5 * Math.SQRT2);
    pass(Math.PI, 45);
    for (const distance of [5, 5, 5.06]) pass(beam, distance);
    expect(Math.ceil(hull.structure.sections[eSection.Bow]!)).toBe(316);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(205);
    expect(Math.ceil(hull.structure.sections[eSection.Stern]!)).toBe(365);
    expect(mid()).toMatchObject({ FAILURE: 0, DAMAGED: 0, ACTIVE: 0, 'NEXT SYS': '—' });
    expect(reports()).toHaveLength(0);

    pass(beam, 5);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(148);
    expect(stateLabel(flight.tank, player.units)).toBe('DAMAGED');
    expect(stateLabel(weapons.pds, player.units)).toBe('DAMAGED');
    expect(mid()).toMatchObject({ FAILURE: 0, DAMAGED: 2, ACTIVE: 2, 'NEXT SYS': 'PDS' });
    expect(reports().map(line => line.text)).toEqual(['FUEL DAMAGED', 'PDS DAMAGED']);

    pass(beam, 5);
    expect(stateLabel(weapons.pds, player.units)).toBe('FAILURE');
    expect(stateLabel(flight.rcs, player.units)).toBe('DAMAGED');
    expect(mid()).toMatchObject({ FAILURE: 1, DAMAGED: 3, ACTIVE: 4, 'NEXT SYS': 'RCS' });
    const changes = [
        'FUEL DAMAGED', 'PDS DAMAGED', 'RCS DAMAGED', 'BAY DAMAGED', 'PDS FAILURE',
    ];
    expect(reports().map(line => line.text)).toEqual(changes);

    pass(beam, 5);
    expect(Math.ceil(hull.structure.sections[eSection.Midships]!)).toBe(10);
    expect(reports()).toHaveLength(5);

    // A single high-warp frame delivers the whole burst, ending with a hull-only report.
    const log = combatFeedback(encounter, player.id);
    expect(log.at(-1)?.kind).toBe('damage');
    const banner = createBridgeReport();
    expect(changes.map((_, i) => banner(log, i * 2000)?.text)).toEqual(changes);
});
