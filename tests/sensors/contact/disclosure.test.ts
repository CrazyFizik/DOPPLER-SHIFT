import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { describe, expect, test, vi } from 'vitest';
import { eShipRank, eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import type { IffReply } from '../../../src/sim/ship/registry';
import { SHIPS } from '../../../src/sim/blueprints';
import { ContactPublisher } from '../../../src/sim/sensors/contact/ContactPublisher';
import { eCategory, eObjectKind, eStandardIdentity, eTrackStatus } from '../../../src/sim/sensors/enums';
import { ContactDisclosure } from '../../../src/sim/sensors/identity/ContactDisclosure';
import { IdentityCatalogue } from '../../../src/sim/sensors/identity/IdentityCatalogue';
import { ContactAffiliation } from '../../../src/sim/sensors/picture/ContactAffiliation';
import { fix, frame, line, point } from '../contacts/sample-looks';

const levels = CmsTuning.Confirmation;
const reply: IffReply = { name: 'Mistral', shipType: eShipType.PatrolShip, prefix: eShipTypeCode.PG,
    rank: eShipRank.III, side: eSide.Red, pennant: 'P12' };
const observer = { side: eSide.Blue, seed: 7, library: [], receiver: SHIPS.burevestnik.radar };
function contact(q: number = levels.Registration)
{
    const row = new ContactPublisher(17, 2, 0);
    row.Assign(1);
    Object.assign(row.Record, { status: eTrackStatus.Confirmed, pos: point(500).pos, quality: q, lastRange: 1, lastUpdate: 1 });
    return row;
}

function echo(time = 1, kind = eObjectKind.Ship)
{
    const log = frame(time);
    fix(log, 2, point(500));
    const look = log.Looks[0];
    IdentityCatalogue.Shared.Capture(look, { kind, blueprintId: kind === eObjectKind.Ship ? 'pike' : undefined });
    return look;
}

describe('instrumental identification, confirmation and declaration', () =>
{
    test('each exact boundary releases only the fields up to it', () =>
    {
        const registration = vi.fn(() => reply);
        for (const [i, q] of Object.values(levels).entries())
        {
            for (const at of [q - Number.EPSILON, q])
            {
                const r = contact(at).Record;
                const facts = ContactDisclosure.Confirm(undefined, r, [echo()], 1, registration);
                const values = [facts?.Category, facts?.Rank, facts?.Type, facts?.Project, facts?.Individual];
                const reached = i + Number(at === q);
                const exact = [eCategory.Vessel, reply.rank, 'Patrol ship', SHIPS.pike.name, reply];
                expect(values).toEqual(exact.map((value, index) => index < reached ? value : undefined));
            }
        }
        expect(registration).toHaveBeenCalledExactlyOnceWith(2);
    });

    test('a skipped rung is filled even without a file, estimate and credentials are untouched', () =>
    {
        const row = contact();
        row.Identity.Observe(echo());
        const { pos, vel, quality, lastRange } = row.Record;
        row.Identify({ ...observer, time: 1 }, () => reply);
        expect(row.Record).toMatchObject({ category: eCategory.Vessel, rankGuess: reply.rank, classGuess: 'Patrol ship',
            designGuess: SHIPS.pike.name, hull: reply, hullObservedAt: 1, hullSure: true, idSide: eSide.Red, sideSure: true,
            identity: eStandardIdentity.Hostile, pos, vel, quality, lastRange });
        expect(row.Record.iff ?? row.Record.lastIff ?? row.Record.replyAt).toBeUndefined();
        expect(row.Record.clues).toContain('ID P12 Mistral');
        const copy = row.Clone(new WeakMap());
        for (const target of [row, copy])
        {
            Object.assign(target.Record, { quality: 0, lastRange: 2, lastUpdate: 2 });
            target.Identity.Observe(echo(2));
            target.Identify({ ...observer, time: 2 }, () => undefined);
            target.Identify({ ...observer, time: 40 });
            expect(target.Record).toMatchObject({ hull: reply, hullSure: true, hullObservedAt: 1, designSure: true });
        }
        expect(copy.Record).toEqual(row.Record);
        row.Identity.BreakAssociation();
        expect(row.Record.hull ?? row.Record.designGuess ?? row.Record.idSide).toBeUndefined();
        expect(copy.Record.hull).toEqual(reply);
    });

    test('the lookup can be absent, has no effect on inference and never proves a friend', () =>
    {
        const ordinary = contact(), known = contact();
        for (const row of [ordinary, known]) row.Identity.Observe(echo());
        ordinary.Identify({ ...observer, time: 1 });
        known.Identify({ ...observer, time: 1 }, () => ({ ...reply, side: eSide.Blue }));
        expect(ordinary.Record.hull).toBeUndefined();
        expect(known.Record.posterior).toEqual(ordinary.Record.posterior);
        expect(known.Record.identity).toBe(eStandardIdentity.AssumedFriend);
        expect(new ContactAffiliation({ ...known.Record, hostileAction: true }, observer.side).Tactical).toBe(eStandardIdentity.Hostile);
    });

    test.each([false, true])('an unsigned neutral claim cannot replace a firm enemy, interrogation=%s', interrogation =>
    {
        const row = contact();
        row.Identity.Observe(echo());
        row.Identify({ ...observer, time: 1 }, () => reply);
        const lie = { ...reply, side: eSide.Neutral, name: 'Cargo', pennant: 'M12', publicOnly: true } as const;
        if (interrogation) row.Record.iff = row.Record.lastIff = lie;
        else row.Identity.HearClaim(lie, 2);
        row.Identify({ ...observer, time: 2 });
        expect(row.Record).toMatchObject({ identity: eStandardIdentity.Hostile, hull: reply, hullSure: true,
            sideSure: true, designSure: true, hullObservedAt: 1 });
        expect(row.Record.clues?.join(' ')).toContain('M12');
        expect(row.Record.iff ?? row.Record.lastIff ?? row.Record.claim).toBeUndefined();
        const clone = row.Clone(new WeakMap());
        for (const file of [row, clone])
        {
            file.Record.quality = 0.1;
            file.Identify({ ...observer, time: 3 });
            expect(file.Record).toMatchObject({ identity: eStandardIdentity.Hostile, hull: reply, hullObservedAt: 1 });
        }
    });

    test('a matching public call cannot erase or re-date independent range identification', () =>
    {
        const row = contact();
        row.Identity.Observe(echo());
        row.Identify({ ...observer, time: 1 }, () => reply);
        const project = row.Record.designGuess;
        row.Identity.HearClaim({ ...reply, rank: undefined }, 2);
        row.Identify({ ...observer, time: 2 });
        expect(row.Record).toMatchObject({ hull: reply, hullSure: true, hullObservedAt: 1,
            designGuess: project, designSure: true, rankSure: true, identity: eStandardIdentity.Hostile });
    });

    test('a current reply takes precedence, an expired conflicting declaration releases confirmed facts', () =>
    {
        const row = contact();
        const signed = { ...reply, pennant: 'P77', side: eSide.Blue };
        row.Record.iff = row.Record.lastIff = signed;
        row.Identity.Observe(echo());
        row.Identify({ ...observer, time: 1 }, () => reply);
        expect(row.Record).toMatchObject({ identity: eStandardIdentity.Friend, iff: signed, designSure: true });
        expect(new ContactAffiliation({ ...row.Record, hostileAction: true }, observer.side).Tactical).toBe(eStandardIdentity.Friend);
        row.Record.iff = undefined;
        row.Record.lastRange = 2;
        row.Identity.Observe(echo(2));
        row.Identify({ ...observer, time: 2 }, () => reply);
        expect(row.Record).toMatchObject({ identity: eStandardIdentity.Hostile, hull: reply, hullSure: true });
        expect(row.Record.lastIff).toBeUndefined();
    });

    test('reacquisition releases the old reply and keeps independently confirmed facts', () =>
    {
        const row = contact();
        const signed = { ...reply, pennant: 'P77', side: eSide.Blue };
        row.Record.iff = row.Record.lastIff = signed;
        row.Record.replyAt = 1;
        row.Identity.Observe(echo());
        row.Identify({ ...observer, time: 1 }, () => reply);
        expect(row.Record.identity).toBe(eStandardIdentity.Friend);
        row.Record.quality = 0;
        row.Identity.Reacquire();
        expect(row.Record.iff ?? row.Record.lastIff ?? row.Record.replyAt).toBeUndefined();
        expect(row.Record.identity).not.toBe(eStandardIdentity.Friend);
        row.Identify({ ...observer, time: 30 });
        expect(row.Record).toMatchObject({ identity: eStandardIdentity.Hostile, hull: reply, hullObservedAt: 1, designSure: true });
        expect(row.Record.clues).not.toContain('IFF P77 BLUE');
        row.Record.iff = row.Record.lastIff = signed;
        row.Identify({ ...observer, time: 31 });
        expect(row.Record.identity).toBe(eStandardIdentity.Friend);
    });

    test('a rank correction removes an incompatible project and its dependent claims', () =>
    {
        const r = contact(levels.Rank).Record;
        Object.assign(r, { rankGuess: eShipRank.II, category: eCategory.Vessel, classGuess: 'Patrol boat',
            designGuess: 'Swift', idSide: eSide.Blue, sideSure: true, hull: reply, hullSure: true });
        ContactDisclosure.Apply(ContactDisclosure.Confirm(undefined, r, [echo()], 1, () => reply)!, r, eSide.Blue);
        expect(r).toMatchObject({ rankGuess: eShipRank.III, rankSure: true, classSure: false, identity: eStandardIdentity.Unknown });
        expect(r.classGuess ?? r.designGuess ?? r.hull ?? r.idSide).toBeUndefined();
    });

    test.each([levels.Registration, levels.Category])('an unresolved DRFM return cannot erase or refresh a confirmed ship at Q=%s', quality =>
    {
        const row = contact();
        row.Identity.Observe(echo());
        row.Identify({ ...observer, time: 1 }, () => reply);
        expect(row.Record.hullSure).toBe(true);

        const log = frame(2);
        fix(log, 2, point(505), { ghost: 'drfm' });
        const look = log.Looks[0];
        IdentityCatalogue.Shared.Capture(look, { kind: eObjectKind.Ship, blueprintId: 'pike' });
        Object.assign(row.Record, { lastUpdate: 2, lastRange: 2 });
        row.Identity.Observe(look);
        row.Identify({ ...observer, time: 2 }, () => reply);
        expect(row.Record).toMatchObject({ hull: reply, hullObservedAt: 1, hullSure: true });
        // A subsequent clean look must not have to earn the same registration again.
        Object.assign(row.Record, { quality, lastUpdate: 3, lastRange: 3 });
        row.Identity.Observe(echo(3));
        row.Identify({ ...observer, time: 3 }, () => reply);
        expect(row.Record).toMatchObject({ identity: eStandardIdentity.Hostile, sideSure: true,
            hull: reply, hullSure: true, designSure: true, hullObservedAt: 1 });
    });

    test('a separated DRFM return has its own profile without ship credentials', () =>
    {
        const log = frame(1);
        fix(log, 17, point(510), { ghost: 'drfm' });
        const look = log.Looks[0];
        IdentityCatalogue.Shared.Capture(look);
        expect(look.Profile).toMatchObject({ Unit: 17, Index: IdentityCatalogue.Shared.RadarDecoy });
        expect(look.Profile?.Origin).toBeUndefined();
    });

    test('only fresh, attributed, single-object corrections can advance disclosure', () =>
    {
        const registration = vi.fn(() => reply);
        const a = echo(), log = frame(1);
        line(log, 2, 0, 0.005);
        const bearing = log.Looks[0];
        IdentityCatalogue.Shared.Capture(bearing, { kind: eObjectKind.Ship, blueprintId: 'pike' });
        const spoof = frame(1);
        fix(spoof, 2, point(500), { ghost: 'drfm' });
        IdentityCatalogue.Shared.Capture(spoof.Looks[0], { kind: eObjectKind.Ship, blueprintId: 'pike' });
        for (const look of [bearing, spoof.Looks[0], { ...a, Profile: undefined },
            { ...a, Absorbed: true }, { ...a, Source: 3 }, { ...a, Time: 0 }])
            expect(ContactDisclosure.Confirm(undefined, contact().Record, [look], 1, registration)).toBeUndefined();
        for (const override of [{ lastRange: 0 }, { status: eTrackStatus.Tentative }, { status: eTrackStatus.Lost },
            { nContacts: 2 }, { pos: null }, { quality: undefined }])
            expect(ContactDisclosure.Confirm(undefined, { ...contact().Record, ...override }, [a], 1, registration)).toBeUndefined();
        expect(registration).not.toHaveBeenCalled();
    });

    test.each([[eObjectKind.Chaff, eCategory.Decoy], [eObjectKind.Asteroid, eCategory.Rock],
        [eObjectKind.Torpedo, eCategory.Ordnance], [eObjectKind.Debris, eCategory.Debris]] as const)
    ('a physical %s can confirm only its own category', (kind, category) =>
    {
        const row = contact(), registration = vi.fn(() => reply);
        row.Identity.Observe(echo(1, kind));
        row.Identify({ ...observer, time: 1 }, registration);
        expect(row.Record).toMatchObject({ category, categorySure: true });
        expect(row.Record.hull ?? row.Record.idSide).toBeUndefined();
        expect(registration).not.toHaveBeenCalled();
    });
});
