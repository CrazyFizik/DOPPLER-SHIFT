import { CmsTuning } from '../../../src/sim/sensors/units/CmsTuning';
import { expect, test } from 'vitest';
import { eStandardIdentity, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { iffReply } from '../../../src/sim/ship/registry';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { fix, frame, OWN, point } from '../contacts/sample-looks';
import { createPicture } from './fixture';

test.each(['coast', 'noisy', 'lost'])('a signed reply belongs to an unbroken association (%s)', path =>
{
    const picture = createPicture(8);
    const ally = createSpaceShip(2, { side: eSide.Blue, hullNumber: 12 }, new PlayerHelm());
    const observe = (time: number, distances: number[], answers = false) =>
    {
        const log = frame(time);
        // A noisy first plot is compatible with the projected point even with a large residual.
        const noisy = path === 'noisy' && time === 121;
        distances.forEach((d, index) => fix(log, index + 2, point(noisy ? d + 50 : d), noisy ? { errAlong: 50 } : {}));
        picture.Integrate(log.Looks, time, OWN, id => point(distances[id - 2]));
        for (const track of picture.Tracks)
        {
            track.AcceptReply(answers && track.Record.key === ally.id
                ? { Source: ally.id, Reply: iffReply(ally.identity) }
                : distances.length ? null : undefined, time);
            track.Identify({ side: eSide.Blue, time, library: [] });
        }
        return picture.RecordByKey(ally.id)!;
    };
    for (let t = 1; t <= 60; t++) observe(t, [1000], true);
    const first = picture.RecordByKey(ally.id)!;
    expect(first.identity).toBe(eStandardIdentity.Friend);
    let time = 60;
    time += path === 'lost' ? CmsTuning.Lost_s + 1 : 60;
    const remembered = observe(time, []);
    expect(remembered.status).toBe(path === 'lost' ? eTrackStatus.Lost : eTrackStatus.Coasting);
    expect(remembered.identity).toBe(eStandardIdentity.Friend);
    expect(remembered.iff).toBeUndefined();
    expect(remembered.lastIff?.pennant).toBe(ally.identity.pennant);
    const fixes = [1000];
    for (let i = 0; i < 20; i++) observe(++time, fixes);
    const back = picture.RecordByKey(ally.id)!;
    expect(back.reference).toBe(first.reference);
    expect(back.status).toBe(eTrackStatus.Confirmed);
    const continuous = path !== 'lost';
    expect(back.identity).toBe(continuous ? eStandardIdentity.Friend : eStandardIdentity.Unknown);
    expect(back.lastIff?.pennant).toBe(continuous ? ally.identity.pennant : undefined);
    expect(observe(++time, fixes, true).identity).toBe(eStandardIdentity.Friend);
});
