import { expect, test } from 'vitest';
import { stepFlightState } from '../../../src/sim/ship/flightState';
import { createCeresRun, createSectorRun, sendSos, stepSectorRun } from '../../../src/game/sector';
import { eCeresPort } from '../../../src/game/ceres/enums';
import { add, deg, fromAngle, length, sub } from '../../../src/sim/vec';

test('from 57,838 km the physical rescue pilot catches F11 before the inbound pass', () =>
{
    const run = createSectorRun(undefined, 4);
    const caller = run.duel.player.helm;
    caller.s.pos = fromAngle(deg(142), 57_838);
    caller.s.vel = fromAngle(deg(-32), 1.952);
    caller.s.propellant = 0;
    sendSos(run);
    run.sos!.reply_s = 0;
    stepSectorRun(run);
    const tug = run.tug!;
    const elapsed = run.sos!.due_s - run.sos!.launched_s;
    let second = 0;
    // Integrate the two real helms, leaving unrelated fleet traffic out of this flight test.
    while (second < 28_000 && !tug.Alongside(caller.s.pos, caller.s.vel))
    {
        stepFlightState(caller);
        stepFlightState(tug.Ship.helm);
        second++;
    }
    expect(second).toBeLessThan(28_000);
    expect(Math.abs(elapsed - second)).toBeLessThan(60);
    expect(length(sub(tug.Ship.helm.s.pos, caller.s.pos))).toBeLessThan(0.5);
    expect(length(sub(tug.Ship.helm.s.vel, caller.s.vel))).toBeLessThan(0.001);
    expect(tug.Ship.helm.s.propellant).toBeGreaterThan(0);
    expect(caller.s.propellant).toBe(0);
    stepSectorRun(run);
    expect(run.propellantCapacity).toBeGreaterThan(0);
    expect(caller.s.propellant).toBe(run.propellantCapacity);
    expect(run.sos).toBeNull();
});

test('the returning tug can regain its moving dispatch berth at Occator', () =>
{
    const run = createCeresRun(undefined, 7);
    const port = run.map.bases[eCeresPort.Occator];
    const caller = run.duel.player.helm;
    caller.s.pos = add(port.pos, { x: 1500, y: 0 });
    caller.s.propellant = 0;
    sendSos(run);
    run.sos!.reply_s = 0;
    stepSectorRun(run);
    const tug = run.tug!;
    const helm = tug.Ship.helm;
    expect(helm.s.pos).toEqual(port.pos);
    expect(helm.s.vel).toEqual(port.velocity);
    // Start the return leg with the residual drift of a completed rescue.
    helm.s.pos = add(port.pos, { x: 20_000, y: -20_000 });
    helm.s.vel = { x: 0.9, y: 0.4 };
    let second = 1;
    while (second < 30_000 && !tug.ReturnToPort())
    {
        stepFlightState(helm);
        run.ceres.Chart.Update(++second);
    }
    expect(second).toBeLessThan(30_000);
    expect(length(sub(helm.s.pos, port.pos))).toBeLessThanOrEqual(1000);
    expect(length(sub(helm.s.vel, port.velocity!))).toBeLessThanOrEqual(0.32);
});
