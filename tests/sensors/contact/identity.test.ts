import { describe, expect, test } from 'vitest';
import { shipView } from '../../../src/sim/ship/view';
import { ContactSymbol } from '../../../src/game/ContactSymbol';
import { ContactAffiliation } from '../../../src/sim/sensors/picture/ContactAffiliation';
import { shipLost } from '../../../src/sim/ship/encounter';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { eAssessment, eCategory, eObjectKind, eStandardIdentity, eTrackStatus } from '../../../src/sim/sensors/enums';
import { ContactPublisher } from '../../../src/sim/sensors/contact/ContactPublisher';
import { IdentityCatalogue } from '../../../src/sim/sensors/identity/IdentityCatalogue';
import { SHIPS } from '../../../src/sim/blueprints';
import { frame, fix, point } from '../contacts/sample-looks';
import { eShipLoss, eShipRank, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import { Scene } from './scene';

function ship()
{
    const row = new ContactPublisher(1, 2, 0);
    row.Assign(1);
    const r = row.Record;
    Object.assign(r, { status: eTrackStatus.Confirmed, pos: point(500).pos, category: eCategory.Vessel, categorySure: true,
        rankGuess: eShipRank.III, rankSure: true, classGuess: 'Corvette', classSure: true, designGuess: 'Burevestnik', designSure: true,
        idSide: eSide.Red, sideSure: true, identity: eStandardIdentity.Hostile });
    return row;
}

function review(row: ContactPublisher, kind: eObjectKind, id = '', duration = 180, source = 2)
{
    for (let time = 1; time <= duration; time++)
    {
        const log = frame(time);
        fix(log, source, point(200), { lock: true });
        const look = log.Looks[0];
        IdentityCatalogue.Shared.Capture(look, { kind, blueprintId: id });
        // Recorded profiles carry their own evidence even when a replay uses different scene keys.
        row.Identity.Observe({ ...look, Source: row.Record.key });
        row.Record.lastUpdate = time;
        row.Identify({ time, side: eSide.Blue, seed: 7, library: [], receiver: SHIPS.burevestnik.radar });
    }
    return row.Record;
}

describe('what is known of a contact', () =>
{
    test('silence retains a firm answer, fresh profiles revise dependent fields at the same number', () =>
    {
        const row = ship();
        row.Identify({ time: 0, side: eSide.Blue, library: [] });
        expect(row.Record).toMatchObject({ classGuess: 'Corvette', designSure: true, idSide: eSide.Red, sideSure: true });
        const revised = review(row, eObjectKind.Ship, 'swift');
        expect(revised).toMatchObject({ number: 1, classGuess: 'Patrol boat', designGuess: SHIPS.swift.name, designSure: true });
        expect(revised.idSide).toBeUndefined();
        const { posterior, classifiedThrough } = revised;
        row.Identify({ time: 210, side: eSide.Blue, library: [] });
        expect(row.Record).toMatchObject({ posterior, classifiedThrough, designGuess: SHIPS.swift.name });
    });

    test('the order of hidden hull keys cannot change a recorded profile without a file', () =>
    {
        const a = review(ship(), eObjectKind.Ship, 'pike', 6, 2);
        const b = review(ship(), eObjectKind.Ship, 'pike', 6, 7);
        expect(a.posterior).toBeDefined();
        expect(b).toEqual(a);
    });

    test('debris retains a known casualty, while an unverified fragment retains no operator', () =>
    {
        for (const [sure, assessment, wreck] of [[true, undefined, true], [false, eAssessment.Mia, true], [false, undefined, false]] as const)
        {
            const row = ship();
            Object.assign(row.Record, { assessment, sideSure: sure });
            const debris = review(row, eObjectKind.Debris);
            expect(debris).toMatchObject({ category: eCategory.Debris, categorySure: true, inert: true, wreck });
            expect(debris.idSide).toBe(wreck ? eSide.Red : undefined);
            expect(debris.classGuess).toBe(wreck ? 'Corvette' : undefined);
        }
    });

    test('a decoy taken for a ship can be struck, and once identified is no casualty', () =>
    {
        const row = ship();
        Object.assign(row.Record, { assessment: eAssessment.Mia, hitAt: 5, miaAt: 605 });
        const decoy = review(row, eObjectKind.Chaff);
        expect(decoy).toMatchObject({ category: eCategory.Decoy, inert: true, wreck: false });
        expect(decoy.assessment ?? decoy.hitAt ?? decoy.miaAt ?? decoy.idSide).toBeUndefined();
    });

    test('a ship broken in a fight stays on the plot as the enemy it was', () =>
    {
        const scene = new Scene([{ Pos: { x: 3_000, y: 0 }, Radar: true, Ship: 'swift' }], 4);
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        scene.Run(200);
        const { number } = scene.Record()!;
        scene.Order({ kind: 'lock', track: number });
        for (let i = 0; i < 900 && !scene.Record()!.sideSure; i++) scene.Run(1);
        const alive = scene.Record()!;
        const known = { classGuess: alive.classGuess, designGuess: alive.designGuess, idSide: alive.idSide, identity: alive.identity };
        expect(known).toMatchObject({ idSide: eSide.Red, identity: eStandardIdentity.Hostile });
        shipLost(scene.Encounter, scene.Others[0], eShipLoss.Bow, scene.Time);
        for (let i = 0; i < 1_200 && !scene.Record()!.wreck; i++) scene.Run(1);
        expect(scene.Record()).toMatchObject({ number, wreck: true, inert: true, ...known });
        const view = shipView(scene.Own, null, scene.Time);
        const row = view.tracks.find(track => track.number === number)!;
        const symbol = new ContactSymbol(row, view.identity.side);
        expect([symbol.Affiliation, symbol.Iff]).toEqual([eStandardIdentity.Hostile, 'ENEMY']);
        expect(ContactReadout.TypeLabel(row).value).toBe('WRECK');
        expect(ContactReadout.ProjectLabel(row).value).toBe('SWIFT-CLASS');
        // Nobody aims at it: for the captain and the point defence a wreck has no side.
        expect(new ContactAffiliation(row, view.identity.side).Operator).toBe(eStandardIdentity.Unknown);
    });

    test('a ship that blows up leaves its mark among the fragments until it is cleared', () =>
    {
        const scene = new Scene([{ Pos: { x: 3_000, y: 0 }, Radar: true, Ship: 'swift' }], 4);
        scene.Listen({ irst: true, esm: true });
        scene.Order({ kind: 'radar', on: true });
        scene.Order({ kind: 'fireControl', on: true });
        scene.Run(200);
        const { number } = scene.Record()!;
        scene.Order({ kind: 'lock', track: number });
        for (let i = 0; i < 900 && !scene.Record()!.sideSure; i++) scene.Run(1);
        shipLost(scene.Encounter, scene.Others[0], eShipLoss.Reactor, scene.Time);
        const mark = () => shipView(scene.Own, null, scene.Time).tracks.find(track => track.number === number);
        scene.Run(3_600, time =>
        {
            const row = mark();
            if (!row?.pos || row.assessment !== eAssessment.Kia) throw new Error(`No mark at ${time}`);
            expect(new ContactSymbol(row, eSide.Blue).Affiliation).toBe(eStandardIdentity.Hostile);
        });
        scene.Order({ kind: 'clearMemory' });
        scene.Run(1);
        expect(mark()).toBeUndefined();
    });

    test('an open message is remembered between messages: the name, the type and the operator stay', () =>
    {
        const scene = new Scene([{ Pos: { x: 9_000, y: 0 } }], 3);
        scene.Listen({ esm: true, irst: true });
        const [ship] = scene.Others;
        ship.transponder.Switch(true);
        const labels = new Set<string>();
        const sides = new Set<string>();
        scene.Run(1_500, time =>
        {
            // It calls every four minutes and is silent between the calls.
            if (time % 240 === 1) ship.transponder.Answer(time, ship.helm.s.pos, ship.helm.s.vel, { ...ship.identity, rank: ship.identity.rank ?? undefined, prefix: eShipTypeCode.FF });
            const row = shipView(scene.Own, null, time).tracks.find(track => track.number === scene.Record()?.number);
            if (time < 300 || !row) return;
            labels.add(`${contactIdentity(row)?.compact} ${ContactReadout.TypeLabel(row).value} ${ContactReadout.ProjectLabel(row).value}`);
            sides.add(`${row.idSide} ${row.sideSure}`);
        });
        expect(scene.Record()?.claim).toBeDefined();
        expect([...labels]).toHaveLength(1);
        expect([...sides]).toEqual(['red true']);
    });
});
