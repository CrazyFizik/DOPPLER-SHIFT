import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { expect, test, vi } from 'vitest';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { eReport } from '../../../src/game/enums';
import { TICKS_PER_SECOND } from '../../../src/sim/clock';
import { Transponder } from '../../../src/sim/comms/Transponder';
import { eStandardIdentity, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eShipType, eShipRank, eSide } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { BridgeLog } from '../../../src/ui/BridgeLog';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { fix, frame, line, point } from './sample-looks';

const merchant = iffReply({ side: eSide.Neutral, shipType: eShipType.Merchant, rank: eShipRank.III, pennant: 'M37', name: 'Juniper' });

/** Replace only the incoming observations. The picture, classification, calls and views run together. */
function bridge()
{
    const observer = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const encounter = createEncounter(1044, [observer]);
    const picture = observer.sensors.contacts;
    const integrate = picture.Integrate.bind(picture);
    const inbox = vi.spyOn(picture, 'Integrate');
    const other = point(1_000);
    const sender = new Transponder();
    return (time: number, visible = true, declaration?: typeof merchant) =>
    {
        const log = frame(time);
        if (declaration) sender.Answer(time, other.pos, other.vel, declaration);
        const reply = sender.Reply(time) ?? undefined;
        if (visible) fix(log, 2, other);
        if (reply) line(log, 2, 0, 0.001, { emitter: eEmitterKind.Transponder, snr: 100 });
        inbox.mockImplementationOnce((_, now, own) => integrate(log.Looks, now, own, () => ({ ...other, reply })));
        encounter.RestoreClock((time - 1) * TICKS_PER_SECOND);
        stepEncounter(encounter, 1);
        const calls = combatFeedback(encounter, observer.id).filter(entry => entry.kind === 'contact');
        return { calls, track: shipView(observer, null, time).tracks[0], rows: BridgeLog.Rows(calls, []) };
    };
}

/** Nobody sees the source any more. The time at which its contact is lost. */
function fade(observe: ReturnType<typeof bridge>, from: number): number
{
    for (let time = from + 30; time < from + CmsTuning.Lost_s; time += 30)
    {
        const { track } = observe(time, false);
        if (track.status !== eTrackStatus.Lost) continue;
        expect(track.lostAge).toBe(0);
        return time;
    }
    throw new Error('The contact was never lost');
}

test('two losses and returns keep one call history until expiry, then the next observation starts a new one', () =>
{
    const observe = bridge();
    const first = observe(1, true, merchant);
    expect(first.rows).toHaveLength(1);
    expect(first.calls.map(call => call.report)).toEqual([eReport.NewContact, eReport.ContactClassified, eReport.ContactIdentified]);
    const expected = first.calls.map(call => call.report);
    let time = 1;
    for (let cycle = 0; cycle < 2; cycle++)
    {
        const lost = fade(observe, time);
        expect(observe(lost + 1, false).track.lostAge).toBe(1);
        time = lost + 2;
        const back = observe(time, true, merchant);
        expected.push(eReport.ContactLost, eReport.ContactRecovered);
        expect(back.calls.map(call => call.report)).toEqual(expected);
        expect(back.track).toMatchObject({ reference: first.track.reference, number: 1, recordAge: time - 1 });
        expect(back.track.lostAge).toBeUndefined();
        expect(back.rows[0].text).toBe('T01 REGAINED');
    }
    const next = observe(fade(observe, time) + CmsTuning.Retention_s + 1, true, merchant);
    expect(next.track).toMatchObject({ number: 2, recordAge: 0 });
    expect(next.track.reference).not.toBe(first.track.reference);
    expect(next.calls.slice(expected.length).map(call => call.report)).toEqual([eReport.ContactLost, ...first.calls.map(call => call.report)]);
});

test('replaying, ageing and renewing the same declaration do not announce new discoveries', () =>
{
    const observe = bridge();
    const fresh = observe(1, true, merchant);
    const last = 1 + SensorTuning.iff.burst_s;
    expect(observe(last).track.claim?.time).toBe(1);
    const aged = observe(last + 1);
    expect(aged.track).toMatchObject({ claimStale: false, classSure: true, sideSure: true });
    expect(contactIdentity(aged.track)).toMatchObject({ compact: 'M37', stale: false });
    expect(ContactReadout.TypeLabel(aged.track)).toMatchObject({ value: 'MERCHANT III', stale: false });
    const renewed = observe(last + 2, true, merchant);
    expect(renewed.track).toMatchObject({ claimStale: false, classSure: true, reference: fresh.track.reference });
    expect(renewed.calls).toEqual(fresh.calls);
    expect(renewed.rows).toEqual(fresh.rows);
});

test('a replacement declaration changes the class once and leaves earlier rows untouched', () =>
{
    const observe = bridge();
    const first = observe(1, true, merchant);
    const revised = iffReply({ ...merchant, shipType: eShipType.Corvette, rank: eShipRank.III });
    const changed = observe(2, true, revised);
    expect(changed.track).toMatchObject({ number: 1, classGuess: 'Corvette', classSure: true });
    expect(changed.calls.slice(first.calls.length).map(call => call.text)).toEqual(['T01 CLASSIFIED CORVETTE']);
    expect(changed.rows.slice(1)).toEqual(first.rows);
    expect(observe(3, true, revised).calls).toEqual(changed.calls);
});

test('a loss dates a public statement, keeps what it told and does not announce it again', () =>
{
    const observe = bridge();
    const first = observe(1, true, merchant);
    const at = fade(observe, 1) + 1;
    const lost = observe(at, false);
    expect(lost.track).toMatchObject({
        status: eTrackStatus.Lost, claimStale: true, classSure: true, rankSure: true, sideSure: true,
        identity: eStandardIdentity.Neutral, reference: first.track.reference,
    });
    expect(contactIdentity(lost.track)).toMatchObject({ compact: 'M37*', stale: true });
    expect(ContactReadout.TypeLabel(lost.track)).toMatchObject({ value: 'MERCHANT III', stale: false });
    const back = observe(at + 1, true, merchant);
    expect(back.track).toMatchObject({ claimStale: false, classSure: true, sideSure: true });
    expect(back.calls.slice(first.calls.length).map(call => call.report)).toEqual([eReport.ContactLost, eReport.ContactRecovered]);
});
