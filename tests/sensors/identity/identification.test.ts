import { expect, test } from 'vitest';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { applyOrder, createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { createRng } from '../../../src/sim/rng';
import { eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import { eStandardIdentity, eBearingSensor, eCategory, eEmitterKind, eIdentityFeature, eObjectKind, eSpectralClass, eTrackStatus } from '../../../src/sim/sensors/enums';
import { IdentityCatalogue } from '../../../src/sim/sensors/identity/IdentityCatalogue';
import { HullIdentification } from '../../../src/sim/sensors/identity/HullIdentification';
import { ContactPublisher } from '../../../src/sim/sensors/contact/ContactPublisher';
import { frame, fix, line, point } from '../contacts/sample-looks';
import { KESTREL_BLUEPRINT, SHIPS } from '../../../src/sim/blueprints';
import type { IClassifierContext } from '../../../src/sim/sensors/identity/ContactIdentity';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import type { IObservation } from '../../../src/sim/sensors/Observation';

const reply = { side: eSide.Red, shipType: eShipType.PatrolShip, name: 'Test', pennant: 'P43', prefix: eShipTypeCode.PG };
function contact(blueprintId = 'ravenIIB', kind = eObjectKind.Ship)
{
    const history = new ContactPublisher(1, 2, 0);
    history.Assign(1);
    Object.assign(history.Record, { status: eTrackStatus.Confirmed, pos: point(500).pos });
    const context: IClassifierContext = {
        side: eSide.Blue, time: 0,
        library: [{ source: 2, blueprintId, reply, emitters: [] }],
        receiver: KESTREL_BLUEPRINT.radar, seed: 7,
    };
    const review = (time: number, look?: IObservation, creditRate = 1) =>
    {
        if (look)
        {
            IdentityCatalogue.Shared.Capture(look, { kind, blueprintId });
            history.Identity.Observe(look);
        }
        history.Record.lastUpdate = time;
        history.Identity.Update({ ...context, time, creditRate });
        return history.Record;
    };
    return { review, history, context };
}

function echo(time: number, distance: number, lock = false, snr = 100, noise = 1): IObservation
{
    const log = frame(time);
    fix(log, 2, point(distance), { ...(lock ? { lock: true as const } : {}), snr: snr / noise, profileQuality: 1 / noise });
    return log.Looks[0];
}

test('a decoy needs repeated resolved observations, not a long gap or a strong first return', () =>
{
    const clean = contact('', eObjectKind.Chaff);
    const noisy = contact('', eObjectKind.Chaff);
    const distant = contact('', eObjectKind.Chaff);
    const separated = contact('', eObjectKind.Chaff);
    separated.review(1, echo(1, 200, true));
    separated.review(2, echo(2, 200, true), 0);
    separated.review(1000);
    const renewed = separated.review(1001, echo(1001, 200, true));
    expect(renewed.category).not.toBe(eCategory.Decoy);
    expect(renewed.inert).toBeFalsy();
    for (let time = 1; time <= 180; time++)
    {
        const r = clean.review(time, echo(time, 200, true));
        noisy.review(time, echo(time, 200, true, 100, 4));
        distant.review(time, echo(time, 4205, true));
        if (time <= 60) expect(r.category).not.toBe(eCategory.Decoy);
        if (time === 100) expect(r).toMatchObject({ category: eCategory.Decoy, categorySure: false, inert: false });
    }
    expect(clean.history.Record).toMatchObject({ category: eCategory.Decoy, categorySure: true, inert: true });
    expect(noisy.history.Record.category).not.toBe(eCategory.Decoy);
    expect(distant.history.Record.inert).toBeFalsy();
});

test('a thermal decoy has to sustain a distinct spectrum before the CMS calls it inert', () =>
{
    const { review, history } = contact('', eObjectKind.Flare);
    for (let time = 1; time <= 200; time++)
    {
        const log = frame(time);
        line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir, spectral: eSpectralClass.Flare, snr: 1000 });
        const track = review(time, log.Looks[0]);
        if (time <= 60) expect(track.category).not.toBe(eCategory.Decoy);
        if (time === 110) expect(track).toMatchObject({ category: eCategory.Decoy, categorySure: false, inert: false });
    }
    expect(history.Record).toMatchObject({ category: eCategory.Decoy, categorySure: true, inert: true });
});

test('the measured spectrum supplies the broad family, even when a hot decoy mimics a ship', () =>
{
    const { review, history } = contact('', eObjectKind.Flare);
    for (let time = 1; time <= 200; time++)
    {
        const log = frame(time);
        line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir, spectral: eSpectralClass.Ntr, snr: 1000 });
        review(time, log.Looks[0]);
    }
    expect(history.Record.category).toBe(eCategory.Vessel);
    expect(history.Record.idSide ?? history.Record.classGuess ?? history.Record.hull).toBeUndefined();
});

test('a blind review, a duplicate, a miss and an outage give no additional certainty', () =>
{
    const { review } = contact();
    const first = echo(1, 1_600);
    const posterior = { ...review(1, first).posterior };
    expect(posterior.category).toBeGreaterThan(0);
    expect(review(2, first).posterior).toEqual(posterior);
    expect(review(10, { ...echo(10, 200), Detected: false }).posterior).toEqual(posterior);
    expect(review(20, echo(20, 200, true), 0).posterior).toEqual(posterior);
    expect(review(1_000).posterior).toEqual(posterior);
});

test('a second channel between two deliveries of the same observation cannot duplicate it', () =>
{
    const ordinary = contact(), repeated = contact();
    const log = frame(1);
    fix(log, 2, point(5_000));
    line(log, 2, 0, 0.01, { emitter: eEmitterKind.Radar });
    for (const look of log.Looks)
    {
        IdentityCatalogue.Shared.Capture(look, { kind: eObjectKind.Ship, blueprintId: 'ravenIIB' });
        ordinary.history.Identity.Observe(look);
        repeated.history.Identity.Observe(look);
    }
    repeated.history.Identity.Observe(log.Looks[0]);
    expect(repeated.review(1).posterior).toEqual(ordinary.review(1).posterior);
});

test('the same information at half CMS rate needs twice as many equal returns', () =>
{
    const healthy = contact(), damaged = contact();
    for (let i = 1; i <= 12; i++)
    {
        const full = healthy.review(i, echo(i, 9_000));
        damaged.review(2 * i - 1, echo(2 * i - 1, 9_000), 0.5);
        const slow = damaged.review(2 * i, echo(2 * i, 9_000), 0.5);
        expect(slow.posterior!.rank).toBeCloseTo(full.posterior!.rank, 10);
    }
});

test.each([false, true])('a close profile takes repeated returns and separates the twins (held %s)', held =>
{
    for (const [id, project] of [['pike', SHIPS.pike.name], ['ravenIIB', SHIPS.ravenIIB.name]])
    {
        const { review, history } = contact(id);
        expect(review(1, echo(1, 600, held)).designSure).not.toBe(true);
        for (let t = 2; t <= 50; t++) review(t, echo(t, 600, held));
        expect(history.Record).toMatchObject({ category: eCategory.Vessel, categorySure: true, rankSure: true,
            classGuess: 'Patrol ship', classSure: true, designGuess: project, designSure: true, hull: reply, hullSure: true });
    }
});

test('a distant size history never separates identical projects', () =>
{
    const { review, history } = contact();
    const rng = createRng(7);
    for (let i = 1; i <= 500; i++)
    {
        review(i, echo(i, 15_000, false, 1 + 30 * rng()));
        expect(history.Record.designSure).not.toBe(true);
        expect(history.Record.hull).toBeUndefined();
    }
});

test.each(['pike', undefined])('a close profile of a separate fragment can reveal only its recorded project (%s)', originProject =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const encounter = createEncounter(7, [observer]);
    const id = encounter.environment.nextId++;
    const { x, y } = observer.helm.s.pos;
    encounter.environment.objects.push({ id, kind: eObjectKind.Debris, originProject,
        pos: { x: x + 500, y }, vel: { ...observer.helm.s.vel }, rcs: 25, ir: 0 });
    applyOrder(observer, { kind: 'radarRange', km: 20_000 });
    applyOrder(observer, { kind: 'radar', on: true });
    stepEncounter(encounter, 1);
    const record = () => observer.sensors.contacts.RecordByKey(id);
    expect(record()?.designGuess).toBeUndefined();
    for (let t = 1; t < 300; t++) stepEncounter(encounter, 1);
    const fragment = record()!;
    expect(fragment).toMatchObject({ category: eCategory.Debris, categorySure: true, designSure: !!originProject });
    expect(fragment.designGuess).toBe(originProject ? SHIPS.pike.name : undefined);
    expect(fragment.hull ?? fragment.idSide ?? fragment.classGuess).toBeUndefined();
});

test('a public statement establishes the operator immediately and outlives the broadcast', () =>
{
    const { review, history } = contact();
    history.Identity.HearClaim({ ...reply, shipClass: 'Raven II' }, 1);
    expect(review(1)).toMatchObject({ classSure: true, designGuess: 'Raven II', idSide: eSide.Red });
    expect(review(1).identity).toBe(eStandardIdentity.Hostile);
    expect(review(1_000)).toMatchObject({ classSure: true, designGuess: 'Raven II', idSide: eSide.Red, identity: eStandardIdentity.Hostile });
});

test('a declaration supplies type and allegiance but no project or borrowed name', () =>
{
    const { review, history } = contact();
    history.Record.iff = reply;
    expect(review(1)).toMatchObject({ classGuess: 'Patrol ship', classSure: true, idSide: eSide.Red });
    expect(history.Record.designGuess ?? history.Record.hull ?? history.Record.posterior).toBeUndefined();
    history.Record.iff = undefined;
    expect(review(2)).toMatchObject({ classGuess: 'Patrol ship', idSide: eSide.Red, identity: eStandardIdentity.Hostile });
    expect(history.Record.designGuess ?? history.Record.hull).toBeUndefined();
});

test('breaking the association withdraws the reply before any following classifier pass', () =>
{
    const { review, history } = contact();
    const row = history.Record;
    row.iff = row.lastIff = { ...reply, side: eSide.Blue };
    expect(review(1).identity).toBe(eStandardIdentity.Friend);
    history.Identity.BreakAssociation();
    expect(row.identity).toBe(eStandardIdentity.Unknown);
    expect(row.lastIff ?? row.iff ?? row.classGuess ?? row.idSide).toBeUndefined();
    expect(row.clues?.some(clue => clue.includes(reply.pennant)) ?? false).toBe(false);
    row.iff = row.lastIff = { ...reply, side: eSide.Blue, publicOnly: true };
    expect(review(2).identity).toBe(eStandardIdentity.AssumedFriend);
});

test('a conflicting public identification breaks authentication without reviving the old friend on expiry', () =>
{
    const { review, history } = contact();
    const row = history.Record;
    row.iff = row.lastIff = { ...reply, side: eSide.Blue };
    expect(review(1).identity).toBe(eStandardIdentity.Friend);
    row.iff = null;
    expect(review(2).identity).toBe(eStandardIdentity.Friend);
    history.Identity.HearClaim({ ...reply, pennant: 'P78', name: 'Corsair' }, 3);
    expect(review(3).identity).toBe(eStandardIdentity.Hostile);
    expect(row.lastIff).toBeUndefined();
    expect(review(4 + SensorTuning.iff.burst_s).identity).toBe(eStandardIdentity.Hostile);
});

test('no match with a file revokes a signed identification, before or after a gap', () =>
{
    const { review, history } = contact('sentinel');
    const row = history.Record;
    // A disputed profile loses to the signed reply on the same contact.
    row.iff = row.lastIff = { ...reply, side: eSide.Blue, shipClass: SHIPS.pike.name };
    for (let t = 1; t <= 12; t++) review(t, echo(t, 200, true));
    expect(row.identity).toBe(eStandardIdentity.Friend);
    row.iff = undefined;
    row.status = eTrackStatus.Coasting;
    expect(review(422)).toMatchObject({ identity: eStandardIdentity.Friend, designGuess: SHIPS.pike.name });
    row.status = eTrackStatus.Confirmed;
    review(423, echo(423, 200, true));
    expect(row.lastIff).toBeDefined();
    expect(row.identity).toBe(eStandardIdentity.Friend);
});

test('sustained contrary profiles displace a remembered ship, a first inconclusive echo does not', () =>
{
    const { review, history } = contact('', eObjectKind.Chaff);
    const row = history.Record;
    row.iff = row.lastIff = { ...reply, side: eSide.Blue };
    expect(review(1).identity).toBe(eStandardIdentity.Friend);
    row.iff = null;
    expect(review(2, echo(2, 200, true)).identity).toBe(eStandardIdentity.Friend);
    for (let time = 3; time <= 180; time++) review(time, echo(time, 200, true));
    expect(row).toMatchObject({ category: eCategory.Decoy, categorySure: true, inert: true, identity: eStandardIdentity.Unknown });
    expect(row.lastIff ?? row.idSide ?? row.classGuess).toBeUndefined();
    expect(review(1000).identity).toBe(eStandardIdentity.Unknown);
});

test('a partial reply leaves room for a compatible observed project without reporting it as a declared fact', () =>
{
    const { review, history } = contact('pike');
    const row = history.Record;
    row.iff = reply;
    expect(review(1).designGuess).toBeUndefined();
    for (let t = 2; t <= 12; t++) review(t, echo(t, 500, true));
    expect(row.designGuess).toBe(SHIPS.pike.name);
    expect(row.designSure).toBe(true);
    expect(row.iff?.shipClass ?? row.hull).toBeUndefined();
    row.iff = undefined;
    expect(review(13, echo(13, 500, true)).designGuess).toBe(SHIPS.pike.name);
    expect(row.hull).toEqual(reply);
    expect(row.hullSure).toBe(true);
    row.iff = reply;
    expect(review(14).designGuess).toBe(SHIPS.pike.name);
    row.iff = { ...reply, side: eSide.Blue };
    expect(review(15).designGuess).toBe(SHIPS.pike.name);
    row.iff = { ...reply, shipClass: SHIPS.ravenIIB.name };
    expect(review(16).designGuess).toBe(SHIPS.ravenIIB.name);
    row.iff = reply;
    expect(review(17).designGuess).toBe(SHIPS.pike.name);
});

test('an incompatible public claim remains a clue without undoing a confirmed hull', () =>
{
    const { review, history } = contact();
    for (let t = 1; t <= 10; t++) review(t, echo(t, 500, true));
    const before = history.Record.posterior;
    const merchant = { name: 'Seagull', side: eSide.Neutral, shipType: eShipType.Merchant, pennant: 'M12', prefix: eShipTypeCode.MS };
    history.Identity.HearClaim(merchant, 11);
    expect(review(11)).toMatchObject({ designGuess: SHIPS.ravenIIB.name, idSide: eSide.Red, hull: reply,
        hullSure: true, sideSure: true, identity: eStandardIdentity.Hostile });
    expect(history.Record.clues?.join(' ')).toContain('M12');
    expect(history.Record.claim).toBeUndefined();
    expect(review(12 + SensorTuning.iff.burst_s)).toMatchObject({ designGuess: SHIPS.ravenIIB.name, idSide: eSide.Red, hull: reply });
    expect(history.Record.posterior).toEqual(before);
    expect(history.Record.clues?.join(' ')).not.toContain('M12');
});

test('an earned name survives loss of position without acquiring a fresh timestamp', () =>
{
    const { history, review } = contact('pike');
    for (let t = 1; t <= 50; t++) review(t, echo(t, 600));
    const record = history.Record;
    expect(record.hull).toEqual(reply);
    const observed = record.hullObservedAt;
    expect(observed).toBeGreaterThan(0);
    record.pos = null;
    const next = review(60);
    expect(next.pos).toBeNull();
    expect(next.hull).toEqual(reply);
    expect(next.hullObservedAt).toBe(observed);
    expect(next.lastIff).toBeUndefined();
});

test('one individual observation cannot name a hull, including on a repeated read', () =>
{
    const { review, history } = contact();
    review(1, echo(1, 200, true));
    const second = echo(2, 200, true);
    const result = review(2, second);
    expect(result.designSure).toBe(true);
    expect(result.posterior!.hull).toBeGreaterThan(SensorTuning.classifier.firm);
    expect(result.hull).toBeUndefined();
    const posterior = result.posterior;
    expect(review(2, second).posterior).toBe(posterior);
    expect(review(3, echo(3, 200, true)).hull).toEqual(reply);
    expect(history.Record.clues?.filter(item => item.includes(reply.pennant))).toHaveLength(1);
});

test('a roster refresh does not erase the evidence of a resolved profile, including a new sibling', () =>
{
    const { review, context, history } = contact();
    for (let t = 1; t <= 10; t++) review(t, echo(t, 500, true));
    const file = context.library[0];
    expect(history.Record.hull).toEqual(reply);
    context.library = [{ ...file }, { ...file, source: 3, blueprintId: 'pike' }];
    expect(review(11).hull).toEqual(reply);
    context.library = [file, { ...file, source: 4, reply: { ...reply, name: 'Swift', pennant: 'P44' } }];
    expect(review(12).hull).toEqual(reply);
    expect(history.Record.designSure).toBe(true);
    expect(history.Record.hullSure).toBe(true);
    expect(history.Record.hullObservedAt).toBe(10);
    expect(history.Record.clues?.join(' ')).toContain(reply.pennant);
});

test('interrogation and search heard together describe a radio set, not an identified vessel', () =>
{
    for (const blueprint of ['pike', 'ravenIIB', 'swift', 'trader'])
    {
        const { history, review } = contact(blueprint);
        Object.assign(history.Record, { pos: null });
        for (let time = 1; time <= 120; time++)
        {
            const log = frame(time);
            for (const emitter of [eEmitterKind.Radar, eEmitterKind.Iff])
            {
                const params = { carrier_GHz: 1, prf_kHz: 1, pulse_us: 1, sigma: 0.01 };
                line(log, 2, 0, 0.01, { emitter, snr: 25, params });
            }
            for (const look of log.Looks)
            {
                IdentityCatalogue.Shared.Capture(look, { kind: eObjectKind.Ship, blueprintId: blueprint });
                history.Identity.Observe(look);
            }
            const track = review(time);
            expect(track.identity).toBe(eStandardIdentity.Unknown);
            expect(track.designGuess ?? track.classGuess ?? track.hull ?? track.idSide).toBeUndefined();
        }
    }
});

test('a wreck needs independent evidence of its parent and reports only the project', () =>
{
    const { review, history } = contact('ravenIIB', eObjectKind.Debris);
    for (let t = 1; t <= 10; t++) expect(review(t, echo(t, 8_000)).designGuess).toBeUndefined();
    for (let t = 11; t <= 20; t++) review(t, echo(t, 300, true));
    expect(history.Record.posterior!.design).toBeGreaterThan(SensorTuning.classifier.firm);
    expect(history.Record.designGuess).toEqual(SHIPS.ravenIIB.name);
    expect(history.Record.idSide ?? history.Record.hull ?? history.Record.classGuess ?? history.Record.rankGuess).toBeUndefined();
});

test('repeated infrared looks cannot reuse a single acceleration observation', () =>
{
    const hot = contact(), fresh = contact();
    for (const c of [hot, fresh])
    {
        Object.assign(c.history.Record, { accel: 0.001, accelerationAt: 1, accelerationSpan: 1 });
        const log = frame(1);
        line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir, spectral: eSpectralClass.Ntr, snr: 1_000 });
        c.review(1, log.Looks[0]);
    }
    for (let time = 2; time <= 30; time++)
    {
        const log = frame(time);
        line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir, spectral: eSpectralClass.Ntr, snr: 1_000 });
        Object.assign(fresh.history.Record, { accel: undefined });
        hot.review(time, log.Looks[0]);
        fresh.review(time, log.Looks[0]);
    }
    expect(hot.history.Record.posterior).toEqual(fresh.history.Record.posterior);
});

test('interference leaves less independent size information even on a bright return outside profile range', () =>
{
    const clear = contact(), noisy = contact();
    const expected = clear.review(1, echo(1, 5_000, false, 100)).posterior!;
    const first = noisy.review(1, echo(1, 5_000, false, 400, 4)).posterior!;
    expect(first.category).not.toBeCloseTo(expected.category, 6);
    for (let t = 2; t <= 4; t++) noisy.review(t, echo(t, 5_000, false, 400, 4));
    expect(noisy.history.Record.posterior!.category).toBeCloseTo(expected.category, 10);
    expect(noisy.history.Record.posterior!.rank).toBeCloseTo(expected.rank, 10);
});

test('a noisy return can still give position while losing detail needed for a close profile', () =>
{
    const clear = contact(), masked = contact();
    for (let t = 1; t <= 12; t++)
    {
        clear.review(t, echo(t, 1_200, false, 10_000));
        masked.review(t, echo(t, 1_200, false, 10_000, 100));
    }
    expect(clear.history.Record.designSure).toBe(true);
    expect(masked.history.Record.designSure).not.toBe(true);
    expect(masked.history.Record.pos).toBeDefined();
});

test('an unconfirmed echo cannot turn radio traffic on a bearing into a measured hull', () =>
{
    const { history, review } = contact('pike');
    Object.assign(history.Record, { pos: null });
    for (let t = 1; t <= 120; t++)
    {
        const log = frame(t);
        for (const emitter of [eEmitterKind.Radar, eEmitterKind.Iff])
            line(log, 2, 0, 0.01, { emitter, params: { carrier_GHz: 1, prf_kHz: 1, pulse_us: 1, sigma: 0.01 } });
        for (const look of log.Looks) history.Identity.Observe(look);
        review(t);
    }
    const before = history.Record.posterior;
    const row = review(121, echo(121, 30_000, false, 0.9));
    expect(row.posterior).toBe(before);
    expect(row.identity).toBe(eStandardIdentity.Unknown);
    expect(row.classGuess ?? row.designGuess ?? row.idSide).toBeUndefined();
});

test.each(['swift', 'pike', 'ravenIIB', 'trader', 'bogatyr'])('recognising a public %s profile does not identify its operator', project =>
{
    const { context, history, review } = contact(project);
    context.library = [];
    for (let t = 1; t <= 10; t++) review(t, echo(t, 500, true));
    const row = history.Record;
    expect(row).toMatchObject({ designGuess: SHIPS[project].name, designSure: true, identity: eStandardIdentity.Unknown });
    expect(row.idSide ?? row.hull).toBeUndefined();
    expect(row.sideSure).toBe(false);
});

test.each([['sentinel', eSide.Blue, eSide.Red], ['herald', eSide.Blue, eSide.Red], ['burevestnik', eSide.Red, eSide.Blue]] as const)(
    'a uniquely licensed %s can establish an opponent even without an individual file', (project, observer, operator) =>
{
    const { context, history, review } = contact(project);
    context.side = observer;
    context.library = [];
    for (let t = 1; t <= 450; t++) review(t, echo(t, 15_000));
    expect(history.Record.designGuess ?? history.Record.classGuess ?? history.Record.idSide).toBeUndefined();
    expect(history.Record.categorySure).not.toBe(true);
    for (let t = 451; t <= 460; t++) review(t, echo(t, 500, true));
    expect(history.Record).toMatchObject({ designGuess: SHIPS[project].name, designSure: true,
        idSide: operator, sideSure: true, identity: eStandardIdentity.Hostile });
    expect(history.Record.hull).toBeUndefined();
});

test.each([eSide.Red, eSide.Blue, eSide.Neutral])('a recognised patrol ship takes its operator from the matching %s file', side =>
{
    const { context, history, review } = contact('pike');
    const registration = { ...reply, side };
    context.library = [{ source: 2, blueprintId: 'pike', reply: registration, emitters: [] }];
    for (let t = 1; t <= 10; t++) review(t, echo(t, 500, true));
    expect(history.Record).toMatchObject({ designGuess: SHIPS.pike.name, hull: registration, hullSure: true,
        idSide: side, sideSure: true });
    if (side === eSide.Neutral) expect(history.Record.identity).toBe(eStandardIdentity.Neutral);
    if (side === eSide.Red) expect(history.Record.identity).toBe(eStandardIdentity.Hostile);
    if (side === eSide.Blue) expect(history.Record.identity).toBe(eStandardIdentity.AssumedFriend);
    const stamp = history.Record.hullObservedAt;
    context.library = [];
    expect(review(11)).toMatchObject({ idSide: side, hull: registration, hullSure: true, hullObservedAt: stamp });
    history.Identity.Reacquire();
    expect(review(12)).toMatchObject({ idSide: side, hull: registration, hullObservedAt: stamp });
    history.Identity.BreakAssociation();
    expect(history.Record.idSide ?? history.Record.hull).toBeUndefined();
});

test('many size samples alone give a contact category at most, including an inert reflector', () =>
{
    for (const kind of [eObjectKind.Asteroid, eObjectKind.Chaff, eObjectKind.Ship])
    {
        for (let seed = 1; seed <= 32; seed++)
        {
            const { context, review } = contact('herald', kind);
            context.seed = seed;
            for (let t = 1; t <= 30; t++)
            {
                const r = review(t, echo(t, 12_000));
                if (r.idSide || r.designGuess || r.classGuess || r.hull || r.categorySure)
                    throw new Error(`${kind} seed ${seed} age ${t} gained detail from size alone`);
            }
        }
    }
});

test('a tentative pennant survives a shallow dip before registration confirms', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    // Isolate the fingerprint vote with a coarser range floor so registration waits for later sweeps.
    const radar = observer.sensors.radar;
    radar.spec = { ...radar.spec, accuracy_km: 5 };
    const vessel = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.sentinel }, new PlayerHelm());
    observer.helm.s.heading = 0;
    vessel.helm.s.pos = point(150).pos;
    for (const ship of [observer, vessel])
    {
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    applyOrder(observer, { kind: 'radarRange', km: 1_000 });
    const encounter = createEncounter(19, [observer, vessel]);
    let proposed: string | undefined;
    let dipped = false;
    for (let t = 1; t <= 120; t++)
    {
        stepEncounter(encounter, 1);
        const track = observer.sensors.contacts.RecordByKey(vessel.id);
        if (!track?.posterior) continue;
        if (track.pos && observer.sensors.radar.range_km === 1_000)
            applyOrder(observer, { kind: 'radarRange', km: 60_000 });
        const support = track.posterior.hull;
        if (!proposed && track.hull)
        {
            expect(track.hullSure).toBe(false);
            expect(support).toBeGreaterThanOrEqual(SensorTuning.classifier.show);
            proposed = track.hull.pennant;
        }
        if (proposed && track.designSure && support > 1 - support && support < SensorTuning.classifier.show)
        {
            expect(track.hull?.pennant).toBe(proposed);
            expect(track.hullSure).toBe(false);
            dipped = true;
        }
    }
    expect(dipped).toBe(true);
    expect(observer.sensors.contacts.RecordByKey(vessel.id)?.hullSure).toBe(true);
});

test('a registered pennant survives a shallow dip in posterior support', () =>
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const vessel = createSpaceShip(2, { side: eSide.Red, hullNumber: 12, blueprint: SHIPS.sentinel }, new PlayerHelm());
    observer.helm.s.heading = 0;
    vessel.helm.s.pos = point(2_000).pos;
    for (const ship of [observer, vessel])
    {
        applyOrder(ship, { kind: 'transponder', on: false });
        applyOrder(ship, { kind: 'radar', on: true });
    }
    applyOrder(observer, { kind: 'radarRange', km: 3_000 });
    // Brief fire-control lock settles Registration quality (above 0.80) before widening to passive-only clues.
    const encounter = createEncounter(19, [observer, vessel]);
    let locked = false;
    let proposed: string | undefined;
    let dipped = false;
    for (let t = 1; t <= 240; t++)
    {
        stepEncounter(encounter, 1);
        const track = observer.sensors.contacts.RecordByKey(vessel.id);
        if (!track) continue;
        if (!locked && track.pos)
        {
            applyOrder(observer, { kind: 'fireControl', on: true });
            applyOrder(observer, { kind: 'lock', track: track.number });
            locked = true;
        }
        if (locked && track.updates >= 4 && observer.sensors.radar.fireControlOn)
        {
            applyOrder(observer, { kind: 'fireControl', on: false });
            applyOrder(observer, { kind: 'radarRange', km: 60_000 });
        }
        if (!track.posterior) continue;
        const support = track.posterior.hull;
        if (!proposed && track.hull)
        {
            expect(track.hullSure).toBe(true);
            proposed = track.hull.pennant;
        }
        if (proposed && track.designSure && support > 1 - support && support < SensorTuning.classifier.show)
        {
            expect(track.hull?.pennant).toBe(proposed);
            expect(track.hullSure).toBe(true);
            dipped = true;
        }
    }
    expect(dipped).toBe(true);
    expect(observer.sensors.contacts.RecordByKey(vessel.id)?.hullSure).toBe(true);
});

test('a second identical file makes the fingerprint ambiguous until a profile resolves it', () =>
{
    const id = new HullIdentification('pike', 2, 91);
    const params = { carrier_GHz: 1, prf_kHz: 1, pulse_us: 1 };
    const first = { source: 2, blueprintId: 'pike', reply, emitters: [{ kind: eEmitterKind.Radar, params }] };
    const second = { ...first, source: 3, reply: { ...reply, name: 'Other', pennant: 'P44' } };
    id.Add(eIdentityFeature.Search, 1e8, 1);
    id.Add(eIdentityFeature.Search, 1e8, 2);
    id.Review([first]);
    expect(id.Name).toEqual(reply);
    id.Review([first, second]);
    expect(id.Name).toBeNull();
    expect(id.Support).toBeCloseTo(0.5, 8);
    const distinct = { ...second, emitters: [{ kind: eEmitterKind.Radar, params: { ...params, prf_kHz: 1.01 } }] };
    id.Review([first, distinct]);
    expect(id.Name).toEqual(reply);
    id.Review([first, second]);
    expect(id.Name).toBeNull();
    id.Add(eIdentityFeature.Profile, 100, 3);
    id.Review([first, second]);
    expect(id.Name).toEqual(reply);
    const support = id.Support;
    id.Review([second, first]);
    expect(id.Name).toEqual(reply);
    expect(id.Support).toBeCloseTo(support, 12);
});

test('a guess at the project names no enemy before the type is settled, and a side once shown stays', () =>
{
    const { review, history } = contact('burevestnik');
    let shown = false;
    for (let t = 1; t <= 60; t++)
    {
        const row = review(t, echo(t, 500, true, 20, 4));
        if (row.idSide !== undefined)
        {
            shown = true;
            expect(row.classSure).toBe(true);
        }
        else expect(shown).toBe(false);
    }
    expect(shown).toBe(true);
    const side = history.Record.idSide;
    // The same source now looks like nothing in particular. The CMS no longer supports a project, the side remains.
    for (let t = 61; t <= 90; t++) review(t);
    expect(history.Record.idSide).toBe(side);
});

test('a statement accepted from a source outlives a wrong match with a model', () =>
{
    const { review, history } = contact('ravenIIB');
    const merchant = { name: 'Seagull', side: eSide.Neutral, shipType: eShipType.Merchant, pennant: 'M12', prefix: eShipTypeCode.MS };
    history.Identity.HearClaim(merchant, 1);
    expect(review(1).identity).toBe(eStandardIdentity.Neutral);
    for (let t = 2; t <= 20; t++)
    {
        history.Identity.HearClaim(merchant, t);
        expect(review(t, echo(t, 500, true)).identity).toBe(eStandardIdentity.Neutral);
    }
    expect(review(500)).toMatchObject({ identity: eStandardIdentity.Neutral, classGuess: 'Merchant' });
});
