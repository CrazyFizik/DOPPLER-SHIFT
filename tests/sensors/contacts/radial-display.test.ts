import { expect, test } from 'vitest';
import { eTrackMode, eTrackSource, eTrackStatus } from '../../../src/sim/sensors/enums';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView, type TrackView } from '../../../src/sim/ship/view';
import { ContactReadout } from '../../../src/ui/ContactReadout';
import { RadialDisplay } from '../../../src/ui/RadialDisplay';
import { ContactRows } from '../../../src/ui/models/ContactRows';
import { navContactDetails } from '../../../src/ui/navContactCard';

const origin = { x: 0, y: 0 };
function sample(radial: number, radialSigma: number, extra: Partial<TrackView> = {}): TrackView
{
    return {
        number: 1, reference: 7, status: eTrackStatus.Confirmed, mode: eTrackMode.Tracking, mature: true,
        pos: { x: 1000, y: 0 }, vel: origin, sources: [eTrackSource.Radar],
        radial, radialSigma, radialAvailable: true, bearing: 0, origin, age: 0,
        errAlong: 1, errCross: 1, uncertainty: Math.SQRT2, ...extra,
    };
}

function display()
{
    const instrument = new RadialDisplay();
    return (row: TrackView) =>
    {
        instrument.Update([row]);
        return new ContactReadout(row, origin).Radial;
    };
}

test('a steady increase through the boundary of two graduations has no backward step', () =>
{
    const show = display();
    const readings = [
        [-0.08970, 0.00922], [-0.09068, 0.01018], [-0.09178, 0.00846],
        [-0.09254, 0.00842], [-0.09306, 0.00914], [-0.09341, 0.01008],
    ].map(([v, sigma]) => show(sample(v, sigma)));
    expect(readings).toEqual(['−0.09', '−0.10', '−0.10', '−0.10', '−0.10', '−0.10']);
    expect(show(sample(-0.111, 0.002))).toBe('−0.11');
});

test('a noisy midpoint cannot alternate adjacent digits, and a clear change appears on its first frame', () =>
{
    const show = display();
    expect(show(sample(-0.382, 0.022))).toBe('−0.40');
    for (const value of [-0.377, -0.374, -0.373, -0.382])
        expect(show(sample(value, 0.022))).toBe('−0.40');
    expect(show(sample(-0.34, 0.022))).toBe('−0.35');
    expect(show(sample(0.34, 0.022))).toBe('+0.35');
    expect(show(sample(0, 0))).toBe('0.00');
    expect(show(sample(0.34, 0.022))).toBe('+0.35');
    expect(show(sample(0.01, 0.022))).toBe('—');
});

test('no previous digit crosses a lifetime, a missing measurement, a new observer or a change of provenance', () =>
{
    for (const change of [{ reference: 8 }, { radialEstimated: true }])
    {
        const show = display();
        show(sample(-0.39, 0.024));
        expect(show(sample(-0.37, 0.024, change))).toBe('−0.35');
    }
    const show = display();
    show(sample(-0.39, 0.024));
    expect(display()(sample(-0.37, 0.024))).toBe('−0.35');
    expect(show(sample(-0.37, 0.024, { radialAvailable: false }))).toBe('—');
    expect(show(sample(-0.37, 0.024))).toBe('−0.35');
    expect(show(sample(-0.39, 0.024, { mode: eTrackMode.Datum }))).toBe('—');
    expect(show(sample(-0.39, 0.024))).toBe('−0.40');
    expect(show(sample(-0.37, 0.024, { status: eTrackStatus.Lost }))).toBe('—');
    expect(show(sample(-0.37, 0.024))).toBe('−0.35');
});

test('list and card use the same digit without changing the observation or its precision', () =>
{
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const instrument = new RadialDisplay();
    instrument.Update([sample(-0.39, 0.024)]);
    const row = sample(-0.37, 0.024);
    const view = { ...shipView(player), tracks: [row] };
    instrument.Update(view.tracks);
    expect(ContactRows.Read(view)[0].cells[3]).toBe('−0.40');
    const card = navContactDetails(view, { kind: 'track', number: row.number })!;
    expect(card.fields.find(field => field.label === 'RV')?.value).toBe('−0.40 KM/S');
    expect(row).toMatchObject({ radial: -0.37, radialSigma: 0.024 });
    instrument.Update([]);
    const next = sample(-0.37, 0.024);
    instrument.Update([next]);
    expect(new ContactReadout(next, origin).Radial).toBe('−0.35');
});
