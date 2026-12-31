import { expect, test } from 'vitest';
import { InformationLadder } from '../../../src/sim/sensors/InformationLadder';
import { eTrackMode, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eShipType, eShipTypeCode, eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../../src/sim/ship/view';
import { deg } from '../../../src/sim/vec';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { ContactRows } from '../../../src/ui/models/ContactRows';
import { eBridgeStation } from '../../../src/ui/enums';
import { navContactDetails } from '../../../src/ui/navContactCard';
import { wpnContactDetails } from '../../../src/ui/wpnContactCard';

const origin = { x: 0, y: 0 };
const sample: TrackView = {
    number: 1, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, mature: true,
    pos: { x: 30, y: 40 }, vel: { x: 1, y: 0 }, velocitySigma: 0.04,
    sources: [eTrackSource.Radar], bearing: 0, origin, age: 0,
    radial: -0.12, radialAvailable: true, radialSigma: 0.3,
    errAlong: 1, errCross: 1, uncertainty: Math.SQRT2,
};

test('display steps choose the first graduation at least as wide as the uncertainty', () =>
{
    const steps = [1, 2, 5, 10];
    expect(InformationLadder.DisplayStep(0, steps)).toBe(1);
    expect(InformationLadder.DisplayStep(2, steps, 1)).toBe(2);
    expect(InformationLadder.DisplayStep(2.1, steps, 1)).toBe(5);
    expect(InformationLadder.DisplayStep(2, steps, 2)).toBe(5);
    expect(InformationLadder.DisplayStep(6, steps, 2)).toBeNull();
    for (const sigma of [NaN, -1, Infinity]) expect(InformationLadder.DisplayStep(sigma, steps)).toBeNull();
    expect(InformationLadder.Scalar(-3, 0.5, steps, 1)?.Value).toBe(-3);
    expect(InformationLadder.Scalar(3, 2, steps, 2)).toBeNull();
    expect(InformationLadder.Scalar(0, 0, steps)?.Value).toBe(0);
    expect(InformationLadder.Scalar(0, 0.5, steps)).toBeNull();
});

test('direction rounds around north even when the angular error exceeds the bearing number', () =>
{
    for (const angle of [89.8, 90, 90.2, -270, 450])
    {
        expect(InformationLadder.Bearing(deg(angle), deg(4), 1)).toEqual({ Value: 0, Step: 5 });
    }
    expect(InformationLadder.Bearing(0, 0)?.Value).toBe(90);
    expect(InformationLadder.Bearing(Math.PI, 0)?.Value).toBe(270);
    expect(InformationLadder.Bearing(0, Math.PI)).toBeNull();
});

test('a coarser angle and unsupported RV are consistent across both cards and lists', () =>
{
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const view = { ...shipView(player), tracks: [sample] };
    const selection = { kind: 'track', number: 1 } as const;
    const reading = new ContactReadout(sample, origin);
    expect(new ContactReadout(sample, origin, 1).Bearing).toBe('036°');
    expect(new ContactReadout(sample, origin, 2).Bearing).toBe('035°');
    expect(reading.Radial).toBe('—');
    for (const details of [navContactDetails(view, selection)!, wpnContactDetails(view, selection)!])
    {
        const values = Object.fromEntries(details.fields.map(row => [row.label, row.value]));
        expect(values).toMatchObject({
            BRG: reading.Bearing, RNG: '50 KM', RV: '—', CRS: reading.Course, SPD: reading.SpeedLabel,
        });
        expect(details.fields.find(field => field.label === 'BRG')?.title).toContain(reading.BearingStep + '°');
    }
    expect(ContactRows.Read(view, eBridgeStation.Navigation)[0].cells.slice(2)).toEqual([reading.Bearing, '50']);
    expect(ContactRows.Read(view, eBridgeStation.Weapon)[0].cells.slice(1, 4)).toEqual([reading.Bearing, '50', '—']);
});

test('a fixed error ellipse projects onto the current line of sight and the transverse direction', () =>
{
    const track = { ...sample, errAxis: 0, errAlong: 30, errCross: 1, uncertainty: Math.hypot(30, 1) };
    const along = new ContactReadout({ ...track, pos: { x: 1_527, y: 0 } }, origin, 1);
    const across = new ContactReadout({ ...track, pos: { x: 0, y: 1_527 } }, origin, 1);
    expect(along.Range).toBe('1,550');
    expect(along.BearingStep).toBe(1);
    expect(across.Range).toBe('1,527');
    expect(across.BearingStep).toBe(2);
    expect(across.Bearing).toBe('000°');
});

test('both cards prefer current declarations to a conflicting type guess and qualify the project estimate', () =>
{
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const selection = { kind: 'track', number: 1 } as const;
    const reply = { side: eSide.Blue, prefix: eShipTypeCode.FS, pennant: 'F21', name: 'Echo', shipType: eShipType.Corvette };
    const track = { ...sample, classGuess: 'Frigate', classSure: true, designGuess: 'Burevestnik-class corvette', designSure: false };
    for (const identity of [{ iff: reply }, { claim: { reply, time: 0 }, claimStale: false }])
    {
        const view = { ...shipView(player), tracks: [{ ...track, ...identity }] };
        const nav = navContactDetails(view, selection)!.fields;
        const wpn = wpnContactDetails(view, selection)!.fields;
        expect(nav.find(f => f.label === 'NAME')?.value).toBe('F21 ECHO');
        expect(wpn.find(f => f.label === 'NAME')?.value).toBe('F21 ECHO');
        expect(nav.find(f => f.label === 'TYP')).toMatchObject({ value: 'CORVETTE', stale: false });
        expect(wpn.find(f => f.label === 'TYP')).toMatchObject({ value: 'CORVETTE', stale: false });
        expect(nav.find(f => f.label === 'CLS')).toMatchObject({ value: 'BUREVESTNIK-CLASS?', title: 'Project estimate / BUREVESTNIK-CLASS?', stale: false });
        expect(wpn.find(f => f.label === 'CLS')).toMatchObject({ value: 'BUREVESTNIK-CLASS?', title: 'Project estimate / BUREVESTNIK-CLASS?', stale: false });
    }
    expect(ContactReadout.ProjectLabel({ ...track, designSure: true })).toMatchObject({ value: 'BUREVESTNIK-CLASS', title: 'Project estimate / BUREVESTNIK-CLASS' });
    const stale = { ...sample, claim: { reply, time: 0 }, claimStale: true };
    expect(ContactReadout.TypeLabel(stale)).toMatchObject({ value: 'CORVETTE', stale: true });
    expect(ContactReadout.TypeLabel({ ...stale, ...track })).toMatchObject({ value: 'FRIGATE', stale: false });
});

test('unknown velocity errors suppress the number and a sub-kilometre error does not read as zero', () =>
{
    const reading = new ContactReadout({ ...sample, velocitySigma: undefined, radialSigma: undefined }, origin);
    expect([reading.Speed, reading.Course, reading.Radial]).toEqual(['—', '—', '—']);
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const selection = { kind: 'track', number: 1 } as const;
    const error = (uncertainty: number) =>
    {
        const view = { ...shipView(player), tracks: [{ ...sample, uncertainty }] };
        return wpnContactDetails(view, selection)!.fields.find(f => f.label === 'ERR')?.value;
    };
    expect(error(0.2)).toBe('<1 KM');
    expect(error(0)).toBe('±0 KM');
    expect(error(Infinity)).toBe('—');
});

test('exact zero speed and range survive without inventing a course or a bearing at the origin', () =>
{
    const track = { ...sample, pos: origin, vel: origin, velocitySigma: 0, radial: 0, radialSigma: 0,
        errAlong: 0, errCross: 0, uncertainty: 0 };
    const reading = new ContactReadout(track, origin);
    expect(reading.DistanceLabel).toBe('0 KM');
    expect(reading.Bearing).toBe('—');
    expect(reading.RadialLabel).toBe('0.00 KM/S');
    expect(reading.SpeedLabel).toBe('0.00 KM/S');
    expect(reading.Course).toBe('—');
    expect(new ContactReadout({ ...track, radialAvailable: false }, origin).RadialLabel).toBe('—');
    expect(new ContactReadout({ ...track, vel: { x: 0, y: 1 }, velocitySigma: 0.02 }, origin).Course).toBe('000°');
});

test('only current supported quantities survive a move from a point to a line or a historical datum', () =>
{
    const line = new ContactReadout({ ...sample, mode: eTrackMode.Bearing, pos: null, errCross: deg(2),
        bearing: Math.PI / 2, sources: [eTrackSource.Infrared], radialAvailable: false }, origin);
    expect(line.Bearing).toBe('000°');
    expect([line.Range, line.Speed, line.Course, line.Radial]).toEqual(['—', '—', '—', '—']);
    const aged = new ContactReadout({ ...sample, mode: eTrackMode.DeadReckoning, uncertainty: 300,
        velocitySigma: 2, status: eTrackStatus.Coasting }, origin);
    expect([aged.Range, aged.Speed, aged.Course]).toEqual(['—', '—', '—']);
    for (const mode of [eTrackMode.Datum, eTrackMode.Lost])
    {
        const frozen = new ContactReadout({ ...sample, radialSigma: 0, mode }, origin);
        expect([frozen.Bearing, frozen.Range, frozen.Speed, frozen.Course, frozen.Radial]).toEqual(['—', '—', '—', '—', '—']);
    }
});
