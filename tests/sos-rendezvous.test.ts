import { expect, test } from 'vitest';
import { advanceSectorFrame, createSectorRun, sendSos, stepSectorRun, tugMark } from '../src/game/sector';
import { pickContact, selectionAfterStep, weaponControls } from '../src/game/contactSelection';
import { navContactDetails } from '../src/ui/navContactCard';
import { wpnContactDetails } from '../src/ui/wpnContactCard';
import { shipView } from '../src/sim/ship/view';
import { deg, dot, fromAngle, length, sub } from '../src/sim/vec';
import { eReport } from '../src/game/enums';

// Recreate the reported relative geometry. F11 is already inbound, faster than the old tender.
function dispatch()
{
    const run = createSectorRun(undefined, 4);
    const player = run.duel.player;
    player.helm.s.pos = fromAngle(deg(142), 57_838);
    player.helm.s.vel = fromAngle(deg(-32), 1.952);
    player.helm.s.propellant = 0;
    sendSos(run);
    run.sos!.reply_s = 0;
    stepSectorRun(run);
    const tug = run.duel.encounter.ships.find(s => s.id === run.tugShipId)!;
    return { run, player, tug };
}

test('the SOS tug puts out towards an inbound ship under its own power', () =>
{
    const { run, player, tug } = dispatch();
    const start = { ...tug.helm.s.pos };
    const fuel = tug.helm.s.propellant;
    const toCaller = sub(player.helm.s.pos, start);
    advanceSectorFrame(run, 120);
    expect(dot(sub(tug.helm.s.pos, start), toCaller)).toBeGreaterThan(0);
    expect(tug.helm.s.propellant).toBeLessThan(fuel);
    expect(tugMark(run)!.pos).toEqual(tug.helm.s.pos);
    expect(run.sos!.due_s).toBeLessThan(57_838 / 2);
});

test('neither a missed ETA nor a fast flyby refuels a ship in distress', () =>
{
    const { run, player, tug } = dispatch();
    run.sos!.due_s = 0;
    stepSectorRun(run);
    expect(run.sos).not.toBeNull();
    expect(player.helm.s.propellant).toBe(0);
    expect(player.beacon.On).toBe(true);
    tug.helm.s.pos = { ...player.helm.s.pos };
    tug.helm.s.vel = { x: 0, y: 0 };
    stepSectorRun(run);
    expect(player.helm.s.propellant).toBe(0);
    expect(run.sos!.due_s).toBeGreaterThan(run.survived_s);
    tug.helm.s.pos = { ...player.helm.s.pos };
    tug.helm.s.vel = { ...player.helm.s.vel };
    stepSectorRun(run);
    expect(run.sos).toBeNull();
    expect(player.helm.s.propellant).toBe(run.propellantCapacity);
    expect(player.beacon.On).toBe(false);
    expect(length(sub(tug.helm.s.vel, player.helm.s.vel))).toBeLessThan(0.01);
    expect(run.bulletins.at(-1)?.report).toBe(eReport.TugAlongside);
});

test('a lost tug cannot deliver fuel on the arrival tick', () =>
{
    const { run, player, tug } = dispatch();
    run.sos!.due_s = 0;
    tug.helm.s.pos = { ...player.helm.s.pos };
    tug.helm.s.vel = { ...player.helm.s.vel };
    tug.units.hull.structure.Destroy();
    stepSectorRun(run);
    expect(run.bulletins.at(-1)?.report).toBe(eReport.TugLost);
    expect(player.helm.s.propellant).toBe(0);
    expect(run.tugShipId).toBeNull();
    expect(tugMark(run)).toBeNull();
});

test('the NAV rescue symbol can be inspected before a sensor fix without creating a weapon track', () =>
{
    const { run, player } = dispatch();
    const mark = tugMark(run)!;
    const view = shipView(player, null);
    const picked = pickContact(view, mark.pos, 14, null, mark);
    expect(picked?.kind).toBe('tug');
    expect(selectionAfterStep(view, picked, mark)).toEqual(picked);
    const fields = navContactDetails(view, picked, [], mark)!.fields;
    expect(fields.find(f => f.label === 'NAME')?.value).toContain('Bogatyr');
    expect(fields.find(f => f.label === 'RV')?.value).toMatch(/^−1\.94/);
    expect(fields.find(f => f.label === 'ETA')?.value).toMatch(/MIN/);
    expect(wpnContactDetails(view, picked)).toBeNull();
    expect(weaponControls(view, picked).state).toBe('NO TARGET');
    expect(selectionAfterStep(view, picked, null)).toBeNull();
});
