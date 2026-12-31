import { expect, test } from 'vitest';
import { createRng } from '../../../src/sim/rng';
import { ContactPicture } from '../../../src/sim/sensors/contact/ContactPicture';
import { eBearingSensor } from '../../../src/sim/sensors/enums';
import type { IKinematics } from '../../../src/sim/sensors/picture/IContactPicture';
import type { IRadarPlot } from '../../../src/sim/sensors/radar/RadarEcho';
import { OWN, fix, frame, line, point } from '../contacts/sample-looks';

const create = () => new ContactPicture(createRng(33), 12);

function sample(book: ContactPicture, t: number, target: IKinematics, own = OWN, change: Partial<IRadarPlot> = {}): void
{
    const log = frame(t, 10);
    const x = target.pos.x - own.pos.x;
    const y = target.pos.y - own.pos.y;
    const range = Math.hypot(x, y);
    const radial = ((target.vel.x - own.vel.x) * x + (target.vel.y - own.vel.y) * y) / range;
    fix(log, 2, target, { range, bearing: Math.atan2(y, x), radial, snr: 1e8, errRadial: 1e-5,
        errCross: 0.01, errAlong: 0.01, ...change });
    book.Integrate(log.Looks, t, own, () => { throw Error('The motion clue read the hidden target'); });
}

test.each([0.005, -0.005])('a resolved Doppler arc records a lower limit for %f km/s² without IR', acceleration =>
{
    const book = create();
    for (let t = 0; t <= 60; t += 10)
        sample(book, t, point(6000 + acceleration * t * t / 2, 0, acceleration * t));
    const r = book.Records[0];
    expect(r.accel).toBeGreaterThan(0.0049);
    expect(r.accel! + r.accelerationMargin!).toBeCloseTo(Math.abs(acceleration), 9);
    expect(r.accelerationAt).toBe(60);
    // Looks at t = 0 and t = 10 stay in TEN; the Doppler arc begins at confirmation (t = 20 -> 60).
    expect(r.accelerationSpan).toBe(40);
    const lower = r.accel;
    const copy = book.Clone(createRng(34));
    for (let t = 70; t <= 130; t += 10)
        sample(book, t, point(6000 + acceleration * 60 * (t - 30), 0, acceleration * 60));
    expect(r.accel).toBe(lower);
    expect(r.accelerationAt).toBe(60);
    expect(copy.Records[0].accel).toBe(lower);
    expect(copy.Records[0].publishedAt).toBe(60);
});

test('a rotating sight line and accelerating observer do not turn a constant velocity into a burn', () =>
{
    const book = create();
    for (let t = 0; t <= 180; t += 10)
        sample(book, t, point(150, 2 * (t - 90), 0, 2), point(t * t * 0.002, 0, t * 0.004));
    expect(book.Records[0].accel).toBeUndefined();
    expect(book.Records[0].accelerationAt).toBeUndefined();
});

test('a noisy arc, a false range and a newer heat bearing supply no acceleration', () =>
{
    const book = create();
    for (let t = 0; t <= 50; t += 10) sample(book, t, point(6000, 0, 0.002 * t), OWN, { errRadial: 0.1 });
    const log = frame(58);
    line(log, 2, 0, 0.01, { kind: eBearingSensor.Ir });
    book.Integrate(log.Looks, 58, OWN, () => point(6000, 0, 5));
    sample(book, 60, point(6000, 0, 0.3), OWN, { ghost: 'drfm' });
    expect(book.Records[0].accel).toBeUndefined();
});

test('a hidden neighbour cannot reset or contaminate the visible Doppler arc', () =>
{
    const book = create();
    for (let t = 0; t <= 30; t += 10) sample(book, t, point(6000));
    const control = book.Clone(createRng(34));
    const covered = frame(35, 10);
    fix(covered, 3, point(6000));
    book.Integrate(covered.Looks, 35, OWN, () => undefined);
    sample(book, 40, point(6000, 0, 0.005));
    sample(control, 40, point(6000, 0, 0.005));
    expect(control.Records[0].accel).toBeGreaterThan(0);
    expect(book.Records[0].accel).toBe(control.Records[0].accel);
});
