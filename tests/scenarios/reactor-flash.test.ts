import { CmsTuning } from '../../src/sim/sensors/units/CmsTuning';
import { expect, test, vi } from 'vitest';
import { combatFeedback } from '../../src/game/combatFeedback';
import { eReport } from '../../src/game/enums';
import { eAssessment, eBearingSensor, eCategory, eTrackSource, eTrackStatus } from '../../src/sim/sensors/enums';
import { createEncounter, recordBlast, shipLost, stepEncounter } from '../../src/sim/ship/encounter';
import { eShipLoss, eSide } from '../../src/sim/ship/enums';
import { createSpaceShip } from '../../src/sim/ship/spaceShip';
import { shipView } from '../../src/sim/ship/view';
import { contact } from '../fixtures/hunter';
import { bridgeFixture, duel } from '../fixtures/sensors';
import { DEG, frame, line, OWN, point } from '../sensors/contacts/sample-looks';

test('radar and radio share a 90,000 km field; beyond it a ship is only a warm source', () =>
{
    const { player, raider } = duel();
    const far = createSpaceShip(3, { side: eSide.Red, hullNumber: 21 }, { orders: () => [] });
    const encounter = createEncounter(1, [player, raider, far]);
    player.helm.s.pos = { x: -20_000, y: 200 };
    raider.helm.s.pos = { x: 70_000, y: 200 };
    far.helm.s.pos = { x: 70_001, y: 200 };
    const samples = new Map<number, number[]>();
    const warm = new Map<number, number[]>();
    for (const ship of encounter.ships)
    {
        vi.spyOn(ship.units.avionics.cms, 'Update').mockImplementation(ctx =>
        {
            samples.set(ship.id, ctx.Others.map(s => s.id));
            warm.set(ship.id, ctx.DistantHeat.map(s => s.id));
            return null;
        });
    }
    stepEncounter(encounter, 1);
    expect(samples.get(player.id)).toEqual([raider.id]);
    expect(samples.get(raider.id)).toEqual([player.id, far.id]);
    expect(samples.get(far.id)).toEqual([raider.id]);
    expect(warm.get(player.id)).toEqual([far.id]);
    expect(warm.get(raider.id)).toEqual([]);
    expect(warm.get(far.id)).toEqual([player.id]);
});

test('a burn beyond the radio field becomes a contact on its true bearing', () =>
{
    const { player, raider } = duel();
    const encounter = createEncounter(1, [player, raider]);
    player.helm.s.pos = { x: 0, y: 0 };
    raider.helm.s.pos = { x: 60_000, y: 80_000 };
    raider.AssignController({ orders: () => [{ kind: 'goTo', point: { x: 60_000, y: 160_000 } }] });
    for (let s = 0; s < 120; s++) stepEncounter(encounter, 1);
    expect(raider.helm.thrust).toBeGreaterThan(0);
    const track = shipView(player, null, 120, encounter.environment, encounter.snapshot).tracks.find(t => t.sources.includes(eTrackSource.Infrared))!;
    expect(track).toBeDefined();
    expect(track.pos).toBeNull();
    const at = raider.helm.s.pos;
    expect(Math.abs(track.bearing - Math.atan2(at.y, at.x))).toBeLessThanOrEqual(CmsTuning.ErrorSigmas * track.errCross + 0.1 * DEG);
    expect(track.errCross).toBeLessThan(3 * DEG);
    // Near the threshold or far over it, the chart knows how strongly the burn is seen.
    expect(track.bearingSignal).toBeGreaterThan(0.5);
});

test.each([90_000, 400_000])('a reactor flash is seen from %i km', range =>
{
    const { encounter, player, raider } = duel();
    const { x, y } = player.helm.s.pos;
    recordBlast(encounter, raider, 0, { x: x + range, y });
    expect(encounter.blasts[0].SeenBy(player.id)).toBe(true);
    expect(encounter.blasts[0].SeenBy(raider.id)).toBe(true);
});

test('a visible reactor flash resolves one MIA despite known debris and another ship in the same direction', () =>
{
    const { encounter, player, raider } = duel();
    const pos = raider.helm.s.pos;
    const missing = contact(48, { key: raider.id, pos, assessment: eAssessment.Mia });
    const other = contact(55, { pos: { x: pos.x * 2, y: pos.y * 2 } });
    const debris = contact(62, { pos, category: eCategory.Debris, categorySure: true });
    bridgeFixture(player).tracks.push(other, missing, debris);
    shipLost(encounter, raider, eShipLoss.Reactor, 0);
    recordBlast(encounter, raider, 0);
    expect(encounter.blasts).toHaveLength(1);
    expect(missing.assessment).toBe(eAssessment.Kia);
    expect(other.assessment).toBeUndefined();
    expect(debris.assessment).toBeUndefined();
    expect(shipView(player, null).tracks.find(t => t.number === 48)?.assessment).toBe(eAssessment.Kia);
    expect(combatFeedback(encounter, player.id).map(entry => entry.text)).toEqual([expect.stringMatching(/^SPLASH T48,/u)]);
});

test('witnesses share the flash but only the bridge with a matching history knows which vessel was lost', () =>
{
    const { player, raider } = duel();
    const patrol = createSpaceShip(3, { side: eSide.Red, hullNumber: 21 }, { orders: () => [] });
    const encounter = createEncounter(1, [player, raider, patrol]);
    const missing = contact(7, { key: raider.id, pos: raider.helm.s.pos, assessment: eAssessment.Mia });
    bridgeFixture(patrol).tracks.push(missing);
    recordBlast(encounter, raider, 0);
    expect(missing.assessment).toBe(eAssessment.Kia);
    expect(combatFeedback(encounter, patrol.id).at(-1)?.report).toBe(eReport.Splash);
    expect(combatFeedback(encounter, player.id).at(-1)?.report).toBe(eReport.Flash);
    expect(player.sensors.contacts.Records).toHaveLength(0);
});

test.each(['unrelated', 'ambiguous', 'displaced', 'lost', 'tentative'])('flash remains unassigned for a match marked %s', reason =>
{
    const { encounter, player, raider } = duel();
    const pos = raider.helm.s.pos;
    const missing = contact(48, {
        pos, key: reason === 'unrelated' ? 900 : raider.id, assessment: eAssessment.Mia,
        status: reason === 'lost' ? eTrackStatus.Lost : reason === 'tentative' ? eTrackStatus.Tentative : eTrackStatus.Confirmed,
    });
    const records = bridgeFixture(player).tracks;
    records.push(missing);
    if (reason === 'ambiguous') records.push(contact(55, { pos }));
    recordBlast(encounter, raider, 0, reason === 'displaced' ? { x: pos.x * 2, y: pos.y * 2 } : pos);
    expect(missing.assessment).toBe(eAssessment.Mia);
    expect(records.some(t => t.assessment === eAssessment.Kia)).toBe(false);
    expect(combatFeedback(encounter, player.id).map(entry => entry.report)).toEqual([eReport.Flash]);
});

test.each([false, true])('a lone bearing can claim a flash, a combined direction cannot (mixed = %s)', mixed =>
{
    const { player, raider, encounter } = duel();
    // Bind the picture's random stream with an empty first pass.
    stepEncounter(createEncounter(1, [player]), 1);
    const picture = player.sensors.contacts;
    for (let time = 2; time <= 60; time++)
    {
        const log = frame(time);
        line(log, raider.id, 0, DEG);
        if (mixed) line(log, 22, 0, DEG, { kind: eBearingSensor.Ir, emitter: 'plume' });
        picture.Integrate(log.Looks, time, OWN, () => point(30_000));
    }
    // Two sources on one bearing show as one row: two contacts presented together, or one track of both.
    expect(picture.BridgeRecords).toHaveLength(1);
    expect(picture.BridgeRecords[0].pos).toBeNull();
    recordBlast(encounter, raider, 60, point(30_000).pos);
    expect(picture.Records.filter(t => t.assessment === eAssessment.Kia)).toHaveLength(mixed ? 0 : 1);
    expect(combatFeedback(encounter, player.id).at(-1)?.report).toBe(mixed ? eReport.Flash : eReport.Splash);
});

test('a repaired observer cannot retroactively witness a flash, and the lost ship sees its own event', () =>
{
    const { player, raider, encounter } = duel();
    const unit = player.units.avionics.irst;
    unit.Destroy();
    recordBlast(encounter, raider, 0);
    unit.Restore();
    expect(encounter.blasts[0].SeenBy(raider.id)).toBe(true);
    expect(encounter.blasts[0].SeenBy(player.id)).toBe(false);
    expect(combatFeedback(encounter, player.id)).toHaveLength(0);
});
