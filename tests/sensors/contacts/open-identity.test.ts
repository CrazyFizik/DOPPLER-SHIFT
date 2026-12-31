import { cmsPicture } from '../../fixtures/sensors';
import { expect, test } from 'vitest';
import { contactIdentity } from '../../../src/game/contactIdentity';
import { Transponder } from '../../../src/sim/comms/Transponder';
import { eStandardIdentity, eCategory, eEmitterKind, eTrackStatus } from '../../../src/sim/sensors/enums';
import { SensorTuning } from '../../../src/sim/sensors/SensorTuning';
import { createEncounter, stepEncounter } from '../../../src/sim/ship/encounter';
import { eShipType, eShipRank, eSide } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { frame, line, OWN, point } from './sample-looks';

const sent = 10;
const last = sent + SensorTuning.iff.burst_s;
const navigation = point(3_000, 4_000, 0.3, 0.4);

/** The observer never interrogates. Only a decoded open reply can supply this name. */
function receiver(side: eSide, repeatAt?: number)
{
    const ship = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    stepEncounter(createEncounter(1, [ship]), 1);
    const picture = cmsPicture(ship);
    const context = { side: ship.identity.side, library: [], origin: OWN.pos, irst: 0, esm: 1 };
    const sender = new Transponder();
    const declaration = iffReply({
        side, name: 'Juniper', rank: eShipRank.III,
        ...(side === eSide.Neutral ? { pennant: 'M37', shipType: eShipType.Merchant }
            : { pennant: 'F37', shipType: eShipType.Corvette }),
    });
    sender.Answer(sent, navigation.pos, navigation.vel, declaration);

    return (time: number, emitter?: eEmitterKind) =>
    {
        const log = frame(time);
        const { pos, vel } = navigation;
        if (emitter) line(log, 2, Math.atan2(pos.y, pos.x), 0.001, { emitter, snr: 100 });
        const state = point(pos.x + vel.x * (time - sent), pos.y + vel.y * (time - sent), vel.x, vel.y);
        if (time === repeatAt) sender.Answer(time, state.pos, state.vel, declaration);
        const source = {
            ...state,
            reply: sender.Reply(time) ?? undefined,
            get identity(): never { throw new Error('The observer read a private ship identity'); },
            get side(): never { throw new Error('The observer read a private ship affiliation'); },
        };
        picture.Integrate(log.Looks, time, OWN, id => id === 2 ? source : undefined);
        for (const contact of picture.Tracks)
        {
            if (contact.Number > 0) contact.Identify({ ...context, time });
        }
        return shipView(ship, undefined, time).tracks;
    };
}

test('a heard open reply supplies navigation, name, class and rank on the first published frame', () =>
{
    const tracks = receiver(eSide.Red)(sent, eEmitterKind.Transponder);
    expect(tracks).toHaveLength(1);
    const [track] = tracks;
    expect(track).toMatchObject({
        pos: navigation.pos, vel: navigation.vel, mature: true, uncertainty: 0,
        category: eCategory.Vessel, classGuess: 'Corvette', classSure: true,
        rankGuess: eShipRank.III, rankSure: true, idSide: eSide.Red, claimStale: false,
    });
    expect(track.iff).toBeUndefined();
    expect(track.lastIff).toBeUndefined();
    expect(track.hull).toBeUndefined();
    expect(track).not.toHaveProperty('key');
    expect(track).not.toHaveProperty('members');
    expect(track).not.toHaveProperty('objectId');
    expect(contactIdentity(track)).toMatchObject({ compact: 'F37', full: 'F37 Juniper', stale: false });
    expect(ContactReadout.TypeLabel(track)).toMatchObject({ value: 'CORVETTE III', stale: false });
    const reading = new ContactReadout(track, OWN.pos);
    expect(reading.DistanceLabel).toBe('5,000 KM');
    expect(reading.Course).toBe('037°');
});

test('an open claim to our own side cannot authenticate a friend', () =>
{
    const observe = receiver(eSide.Blue);
    for (const time of [sent, last])
    {
        const [track] = observe(time, eEmitterKind.Transponder);
        expect(track.iff).toBeUndefined();
        expect(track.identity).toBe(eStandardIdentity.AssumedFriend);
        expect(track.claim?.time).toBe(sent);
        expect(track.claimStale).toBe(false);
    }
});

test('what an open claim said of class and side outlives the message', () =>
{
    const observe = receiver(eSide.Red);
    const [fresh] = observe(sent, eEmitterKind.Transponder);
    const [boundary] = observe(last, eEmitterKind.Transponder);
    expect(boundary.reference).toBe(fresh.reference);
    expect(boundary.claimStale).toBe(false);
    expect(boundary.classSure).toBe(true);
    const [aged] = observe(last + 1);
    expect(aged.reference).toBe(fresh.reference);
    expect(aged).toMatchObject({ claimStale: false, classSure: true, rankSure: true, sideSure: true, idSide: eSide.Red, identity: boundary.identity });
    expect(contactIdentity(aged)).toMatchObject({ compact: 'F37', full: 'F37 Juniper', stale: false });
    expect(ContactReadout.TypeLabel(aged)).toMatchObject({ value: 'CORVETTE III', stale: false });
    // Once nothing holds the contact, its name is marked as an old one. The class and the side stay.
    let track = aged;
    for (let time = last + 2; time < last + 2_000 && track.status === eTrackStatus.Confirmed; time++) [track] = observe(time);
    expect(track).toMatchObject({ status: eTrackStatus.Coasting, claimStale: true, classSure: true, sideSure: true, idSide: eSide.Red });
    expect(contactIdentity(track)).toMatchObject({ compact: 'F37*', stale: true });
});

test('a merchant that calls again is the same contact, neutral all the while', () =>
{
    const repeat = last + 2;
    const observe = receiver(eSide.Neutral, repeat);
    const [first] = observe(sent, eEmitterKind.Transponder);
    expect(first.identity).toBe(eStandardIdentity.Neutral);
    const [between] = observe(last + 1);
    expect(between.identity).toBe(eStandardIdentity.Neutral);
    expect(contactIdentity(between)?.compact).toBe('M37');
    const [renewed] = observe(repeat, eEmitterKind.Transponder);
    expect(renewed.reference).toBe(first.reference);
    expect(renewed.claim?.time).toBe(repeat);
    expect(renewed.identity).toBe(eStandardIdentity.Neutral);
    expect(contactIdentity(renewed)).toMatchObject({ compact: 'M37', stale: false });
    expect(ContactReadout.TypeLabel(renewed)).toMatchObject({ value: 'MERCHANT III', stale: false });
});

test('an ordinary signal does not reveal the source name or navigation even during an unheard reply', () =>
{
    const observe = receiver(eSide.Blue);
    const heard = observe(sent, eEmitterKind.Radar);
    for (const track of heard) expect(contactIdentity(track)).toBeNull();
    let tracks = heard;
    for (let time = sent + 1; time <= sent + 30; time++) tracks = observe(time, eEmitterKind.Radar);
    expect(tracks).toHaveLength(1);
    const [track] = tracks;
    expect(track.claim).toBeUndefined();
    expect(track.iff).toBeUndefined();
    expect(track.pos).toBeNull();
    expect(contactIdentity(track)).toBeNull();
});
