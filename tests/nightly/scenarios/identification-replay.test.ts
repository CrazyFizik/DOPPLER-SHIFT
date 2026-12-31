import '../../fixtures/coldShips';
import { expect, test } from 'vitest';
import { duel, raiderTrack, stepUntil } from '../../fixtures/weapons';
import { PIKE_BLUEPRINT } from '../../../src/sim/fleetBlueprints';
import { stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { trackRelation } from '../../../src/sim/ship/registry';
import { eStandardIdentity, eCategory, eTrackStatus, eEmitterKind, eTrackSource } from '../../../src/sim/sensors/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';

// Use the normal game clock for long card histories. The observation window bounds the replay only.
const hour = 3600;

function Opening(range = 4_000)
{
    const scene = duel(range, PIKE_BLUEPRINT);
    const { encounter, player, raider } = scene;
    const step = (seconds: number) =>
    {
        for (let i = 0; i < seconds; i++) stepEncounter(encounter, 1);
    };
    const track = () => player.sensors.contacts.RecordByKey(raider.id);
    return { ...scene, step, track };
}

test('the same row can show category and rank long before the project and an explicit name', () =>
{
    const { raider, step, order, track } = Opening();
    raider.transponder.Switch(false);
    raider.sensors.radar.on = false;
    order({ kind: 'radar', on: true });
    order({ kind: 'radarRange', km: 8_000 });
    const first = stepUntil(step, () => track()?.category !== undefined, hour);
    expect(Number.isFinite(first)).toBe(true);
    const { reference, number } = track()!;
    expect(track()).toMatchObject({ category: eCategory.Vessel, identity: eStandardIdentity.Unknown });
    expect(track()?.sideSure).toBeFalsy();
    raider.sensors.radar.on = true;
    for (let t = 0; t < hour; t += 10)
    {
        step(10);
        const row = track()!;
        expect(row.reference).toBe(reference);
        expect(row.sideSure).not.toBe(true);
        expect(row.designSure).not.toBe(true);
        expect(trackRelation(eSide.Blue, row)).toBe(eStandardIdentity.Unknown);
        expect(row.hull).toBeUndefined();
    }
    expect(track()?.categorySure).toBe(true);
    expect(track()?.rankGuess).toBeDefined();
    expect(track()?.iff).toBeNull();
    expect(track()?.lastIff).toBeUndefined();

    raider.transponder.Switch(true);
    step(1);
    expect(track()).toMatchObject({ number, reference, idSide: eSide.Red, sideSure: true,
        classGuess: 'Patrol ship', designGuess: PIKE_BLUEPRINT.name, designSure: true,
        iff: { name: raider.identity.name, shipClass: PIKE_BLUEPRINT.name } });
    expect(trackRelation(eSide.Blue, track()!)).toBe(eStandardIdentity.Hostile);
    expect(track()?.hull).toBeUndefined();
});

test('an early category guess is distinct from firm identification and an earned name', () =>
{
    function Measure(start?: number, emitting = false)
    {
        // Start beyond the distance at which one confirmed search fix already settles the category.
        const { player, raider, step, order, track } = Opening(6_000);
        let first: number | undefined;
        let firm: number | undefined;
        let rank: number | undefined;
        let tentativeSide: number | undefined;
        let named: number | undefined;
        raider.transponder.Switch(false);
        raider.sensors.radar.on = emitting;
        // Compare radar and intercept evidence without a separate thermal classification.
        player.units.avionics.irst.SetSwitchedOff(true);
        order({ kind: 'radar', on: true });
        order({ kind: 'radarRange', km: 8_000 });
        for (let time = 1; time <= hour; time++)
        {
            step(1);
            if (time === start)
            {
                order({ kind: 'fireControl', on: true });
                order({ kind: 'lock', track: raiderTrack(player, raider) });
            }
            const row = track();
            if (row?.category === undefined) continue;
            if (first === undefined)
            {
                first = time;
                expect(row.category).toBe(eCategory.Vessel);
                // A transmitting hull can be settled at once: its signals and its echo may meet in one review.
                if (!emitting) expect(row.categorySure).toBe(false);
                expect(row.classSure).toBeFalsy();
            }
            if (row.categorySure) firm ??= time;
            if (row.rankSure) rank ??= time;
            if (tentativeSide === undefined && row.idSide === eSide.Red && !row.sideSure)
            {
                tentativeSide = time;
                expect(trackRelation(eSide.Blue, row)).toBe(eStandardIdentity.Unknown);
                expect(row.hull).toBeUndefined();
            }
            if (row.hull && named === undefined)
            {
                named = time;
                expect(row.designSure).toBe(true);
                expect(row.hullObservedAt).toBeGreaterThan(first);
            }
        }
        return { first, firm, rank, tentativeSide, named, final: track(), name: raider.identity.name,
            frame: Math.ceil(RadarControls.Frame_s(player.sensors.radar)) };
    }
    const search = Measure();
    // Give both runs the same tentative classification before requesting a directed look.
    expect(search.first).toBeDefined();
    const start = search.first! + 1;
    const held = Measure(start);
    expect(search.first).toBeLessThan(start);
    expect(held.first).toBe(search.first);
    expect(held.firm).toBeGreaterThan(start);
    // Count an unreached confirmation as censored at the end of the same observation window.
    expect(held.firm).toBeLessThan(search.firm ?? hour);

    // The same public hull gives away its likely operator by interrogating. A late
    // lock improves the rank estimate but cannot change the preceding observations.
    const loud = Measure(undefined, true);
    expect(loud.firm).toBeLessThan(held.firm!);
    expect(loud.tentativeSide).toBeDefined();
    const lateStart = loud.tentativeSide! + loud.frame;
    const late = Measure(lateStart, true);
    expect(late.first).toBe(loud.first);
    expect(late.firm).toBeGreaterThanOrEqual(late.first!);
    expect(late.firm).toBe(loud.firm);
    expect(late.rank).toBeGreaterThan(lateStart);
    expect(late.rank).toBeLessThan(loud.rank!);
    expect(late.tentativeSide).toBeLessThan(late.named!);
    expect(held.tentativeSide).toBeUndefined();
    for (const replay of [held, late])
    {
        expect(replay.final).toMatchObject({ category: eCategory.Vessel, categorySure: true,
            classGuess: 'Patrol ship', classSure: true, designGuess: PIKE_BLUEPRINT.name, designSure: true,
            idSide: eSide.Red, sideSure: true, identity: eStandardIdentity.Hostile,
            hull: { name: replay.name }, hullSure: true });
        expect(replay.final?.lastIff).toBeUndefined();
    }
});

test('distant passive reception cannot resolve two patrol projects sharing the same search set', () =>
{
    const { player, raider, step } = duel(15_000, PIKE_BLUEPRINT);
    raider.transponder.Switch(false);
    raider.sensors.radar.on = true;
    expect(player.sensors.radar.on).toBe(false);
    let held = 0;
    for (let time = 1; time <= 600; time++)
    {
        step(1);
        const track = player.sensors.contacts.RecordByKey(raider.id);
        if (!track || track.status === eTrackStatus.Lost || track.status === eTrackStatus.Tentative) continue;
        held++;
        expect(track.designSure).not.toBe(true);
        expect(track.hull).toBeUndefined();
    }
    expect(held).toBeGreaterThan(0);
});

test('shared observations establish a vessel on a bearing without inventing a project or pennant', () =>
{
    const { player, raider, step, track } = Opening();
    expect(player.sensors.radar.on).toBe(false);
    raider.transponder.Switch(false);
    raider.sensors.radar.on = true;
    let first: number | undefined;
    let firm: number | undefined;
    for (let t = 1; t <= hour; t++)
    {
        step(1);
        const row = track();
        if (!row) continue;
        expect(row.pos).toBeNull();
        expect(row.designSure).not.toBe(true);
        expect(row.sideSure).not.toBe(true);
        expect(row.hull).toBeUndefined();
        if (row.category !== undefined) first ??= t;
        if (row.categorySure) firm ??= t;
    }
    expect(first).toBeLessThan(firm!);
    const row = track()!;
    expect(row).toMatchObject({ status: eTrackStatus.Confirmed, category: eCategory.Vessel,
        categorySure: true, identity: eStandardIdentity.Unknown, pos: null });
    expect(trackRelation(eSide.Blue, row)).toBe(eStandardIdentity.Unknown);
    expect(row.emitters?.some(e => e.kind === eEmitterKind.Radar)).toBe(true);
    expect(row.sourceSeen[eTrackSource.Esm]).toBeDefined();
    expect(row.sourceSeen[eTrackSource.Radar]).toBeUndefined();
    expect(row.lastIff).toBeUndefined();
});
