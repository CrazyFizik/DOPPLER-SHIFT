import { expect, test } from 'vitest';
import { Signature } from '../src/sim/sensors/signals/Signature';
import { KESTREL_BLUEPRINT } from '../src/sim/blueprints';
import { SensorTuning } from '../src/sim/sensors/SensorTuning';
import { eEmitterKind, eTrackMode, eTrackSource, eTrackStatus } from '../src/sim/sensors/enums';
import { lockAim } from '../src/sim/encounter/scene';
import { eSide } from '../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../src/sim/ship/spaceShip';
import { shipView } from '../src/sim/ship/view';
import { eFixSource, eGuidanceLaw, eGuidanceMode, eGuidanceState, eLaunchLock, eLaunchReason } from '../src/sim/weapons/enums';
import { Torpedo } from '../src/sim/weapons/torpedo/Torpedo';
import { RoundReadout } from '../src/sim/weapons/reports/RoundReadout';
import { LaunchChannel } from '../src/sim/weapons/control/LaunchChannel';
import { TorpedoCatalogue } from '../src/sim/weapons/catalog/TorpedoCatalogue';
import { WeaponControlSystem } from '../src/sim/weapons/control/WeaponControlSystem';
import { WEAPON_TUNING } from '../src/sim/weapons/tuning';
import { salvoOrder, tubeOrder, weaponControls } from '../src/game/contactSelection';
import { at, bridgeFixture, preparedSolution, searching, setFixtureEstimate } from './fixtures/sensors';
import { contact } from './fixtures/hunter';

function rig() {
  const ship = createSpaceShip(61, { side: eSide.Blue, hullNumber: 61, blueprint: {
    ...KESTREL_BLUEPRINT, tubes: 4, loadout: { cmd: 12 },
  } }, new PlayerHelm());
  const picture = bridgeFixture(ship);
  const track = contact(4, { reference: 204, key: 1717, pos: { x: 2000, y: 40 }, vel: { x: 1, y: 2 }, lastUpdate: 2, lastRange: 2 });
  picture.tracks = [track];
  return { ship, picture, track };
}

test('two buttons share one clock, keep their own tracks and do not reserve a second load on a repeated click', () => {
  const { ship, picture, track } = rig();
  const second = contact(8, { reference: 208, pos: { x: -2000, y: 0 }, vel: { x: 0, y: 0 }, lastUpdate: 2, lastRange: 2 });
  picture.tracks = [track, second];
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 2 }, 3);
  ship.ApplyOrder({ kind: 'launch', track: 8, tube: 1 }, 3);
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, 3);
  const first = ship.OperateWeapons(4);
  expect(first.map(shot => shot.launchNumber)).toEqual([1]);
  expect(first[0]).toMatchObject({ trackNumber: 4, ownerId: ship.id, type: 'cmd', aim: { pos: { x: 2002, y: 44 } } });
  expect(first[0].aim.pos).toEqual(shipView(ship, null, 4).tracks[0].pos);
  expect(Object.isFrozen(first[0])).toBe(true);
  expect(Object.isFrozen(first[0].aim.pos)).toBe(true);
  expect(ship.Bay.Total).toBe(11);
  expect(ship.Bay.Tubes[2].readyAt).toBeGreaterThan(4);
  expect(ship.Bay.Tubes[1].readyAt).toBe(0);
  expect(ship.Wcs.Launches).toHaveLength(1);
  expect(ship.Reservations()).toEqual(new Set([8]));
  const selected = { kind: 'track', number: 4, reference: 204 } as const;
  expect(tubeOrder(shipView(ship, null, 4), selected, 1)).toBeNull();
  expect(tubeOrder(shipView(ship, null, 4), selected, 0)).not.toBeNull();
  const due = 4 + WEAPON_TUNING.tubes.salvoInterval_s;
  expect(ship.OperateWeapons(due - 0.01)).toHaveLength(0);
  expect(ship.OperateWeapons(due)).toMatchObject([{ launchNumber: 2, trackNumber: 8, trackReference: 208 }]);
  expect(ship.Wcs.LastLaunch).toBe(due);
  expect(ship.Wcs.Launches).toHaveLength(0);
  expect(ship.Bay.Total).toBe(10);
  expect(ship.OperateWeapons(due + 600)).toHaveLength(0);
  ship.helm.s.pos.x += 50;
  expect(first[0].pos.x).not.toBe(ship.helm.s.pos.x);
});

test('a salvo and a manual request share the release gap, including after cancellation', () => {
  const { ship } = rig();
  const interval = WEAPON_TUNING.tubes.salvoInterval_s;
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 2 }, 3);
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 3);
  ship.ApplyOrder({ kind: 'salvo', track: 4 }, 3);
  expect(ship.Reservations()).toEqual(new Set([4]));
  expect(ship.OperateWeapons(4)).toHaveLength(1);
  expect(ship.Wcs.Salvo?.pending).toEqual([1, 3]);
  expect(ship.OperateWeapons(4 + interval)).toMatchObject([{ launchNumber: 2 }]);
  expect(ship.OperateWeapons(4 + 2 * interval)).toMatchObject([{ launchNumber: 3 }]);
  expect(ship.Wcs.Salvo?.pending).toEqual([3]);
  ship.ApplyOrder({ kind: 'salvo', track: null }, 5 + 2 * interval);
  ship.ApplyOrder({ kind: 'salvo', track: 4 }, 5 + 2 * interval);
  expect(ship.OperateWeapons(5 + 2 * interval)).toHaveLength(0);
  expect(ship.OperateWeapons(4 + 3 * interval)).toMatchObject([{ launchNumber: 4 }]);
  expect(ship.Wcs.Salvo).toBeNull();
  expect(ship.Bay.Total).toBe(8);
});

test.each([1, 60])('consecutive keys and SALVO both release the second load exactly one minute later at %i Hz', hz => {
  const start = hz === 60 ? 487 : 4; // Fractional epoch that rounds upward when 60 s is added.
  const gap = 60 * hz;
  function fire(salvo: boolean) {
    const { ship } = rig();
    const ready = [true, true, false, false];
    ship.ApplyOrder(salvo ? { kind: 'salvo', track: 4, ready } : { kind: 'launch', track: 4, tube: 0 }, 3);
    const first = ship.OperateWeapons(start / hz);
    if (!salvo) ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, start / hz);
    expect(ship.OperateWeapons((start + 1) / hz)).toHaveLength(0);
    expect(shipView(ship, null, (start + 1) / hz).weapons.tubeQueued).toEqual([false, true, false, false]);
    expect(ship.OperateWeapons((start + gap - 1) / hz)).toHaveLength(0);
    const second = ship.OperateWeapons((start + gap) / hz);
    expect(second).toHaveLength(1);
    return [...first, ...second];
  }
  expect(fire(false)).toEqual(fire(true));
});

test('a deferred key drops a lost lifetime and cannot spend a later reload', () => {
  const { ship, picture } = rig();
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 0 }, 2);
  expect(ship.OperateWeapons(3)).toHaveLength(1);
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, 4);
  expect(ship.OperateWeapons(5)).toHaveLength(0);
  const copy = ship.Wcs;
  expect(copy.Launches).toHaveLength(1);
  picture.tracks = [contact(4, { reference: 999 })];
  expect(ship.OperateWeapons(6)).toHaveLength(0);
  expect(ship.Wcs.Launches).toHaveLength(0);
  expect(ship.OperateWeapons(700)).toHaveLength(0);
  expect(ship.Bay.Total).toBe(11);
});

test('orders revalidate the cue, load and power, cancellation never spends a serial or invents ammunition', () => {
  const { ship, picture, track } = rig();
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
  ship.ApplyOrder({ kind: 'salvo', track: 4 }, 2);
  picture.tracks = [contact(4, { reference: 204, pos: null, bearingAvailable: false })];
  expect(ship.OperateWeapons(3)).toHaveLength(0);
  expect(ship.Wcs.Salvo).toBeNull();
  picture.tracks = [track];
  ship.ApplyOrder({ kind: 'salvo', track: 4 }, 4);
  ship.ApplyOrder({ kind: 'salvo', track: null }, 4);
  ship.ApplyOrder({ kind: 'launch', track: 4, tube: 0 }, 4);
  ship.ApplyOrder({ kind: 'tubeLoad', tube: 0, type: 'arm' }, 4);
  expect(ship.OperateWeapons(5)).toHaveLength(0);
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 6);
  ship.ApplyOrder({ kind: 'salvo', track: 4 }, 6);
  ship.Bay.powered = false;
  expect(ship.OperateWeapons(7)).toHaveLength(0);
  ship.Bay.powered = true;
  expect(ship.OperateWeapons(8)).toHaveLength(0);
  expect(ship.Wcs.TotalLaunches).toBe(0);
  expect(ship.Wcs.LastLaunch).toBe(-Infinity);
  expect(ship.Bay.Total).toBe(12);
  expect(ship.Reservations().size).toBe(0);
});

test('an automatic change of reference follows only the original pair and transfers no facts', () => {
  const { ship, picture } = rig();
  const wcs = new WeaponControlSystem(ship.id, ship.blueprint.tubeSize);
  const before = ship.PublishPicture(2);
  wcs.Submit({ kind: 'launch', track: 4, reference: 204 }, before, ship.Bay);
  wcs.Submit({ kind: 'salvo', track: 4 }, before, ship.Bay);
  const key = { number: 4, reference: 219 };
  wcs.FollowEcho({ From: { number: 4, reference: 205 }, To: key });
  expect(wcs.Launches[0].reference).toBe(204);
  wcs.FollowEcho({ From: { number: 4, reference: 204 }, To: key });
  expect(wcs.Launches[0]).toEqual({ track: 4, reference: 219, tube: null });
  expect(wcs.Salvo?.reference).toBe(219);
  wcs.FollowEcho({ From: key, To: { number: 8, reference: 219 } });
  expect(wcs.Launches[0]).toEqual({ track: 8, reference: 219, tube: null });
  expect(wcs.Salvo?.track).toBe(8);
  picture.tracks = [contact(8, { reference: 219, status: eTrackStatus.Lost, mode: eTrackMode.Lost })];
  expect(wcs.Update(ship.helm.s, ship.PublishPicture(3), ship.Bay)).toHaveLength(0);
  expect(wcs.Salvo).toBeNull();
  expect(wcs.Launches).toHaveLength(0);
  expect(before.Resolve(4)?.reference).toBe(204);
});

test('a CMD salvo follows the selected DR prediction into a fixed datum without manufacturing support', () =>
{
    const { ship, picture } = rig();
    const selected = { kind: 'track', number: 4, reference: 204 } as const;
    const stale = contact(4, { reference: 204, status: eTrackStatus.Coasting, mode: eTrackMode.DeadReckoning,
        sources: [], lastRange: 2, lastUpdate: 4, pos: { x: 37100, y: 0 }, vel: { x: 1, y: 2 } });
    picture.tracks = [stale];
    const view = shipView(ship, null, 8);
    expect(weaponControls(view, selected)).toMatchObject({ readyForTarget: 4, fireReason: '', salvoAllowed: true });
    const order = salvoOrder(view, selected)!;
    ship.ApplyOrder(order, 8);
    const [first] = ship.OperateWeapons(10);
    expect(first).toMatchObject({ sourceTime: 4, rangedAt: 2, aim: { pos: { x: 37106, y: 12 }, vel: { x: 1, y: 2 }, time: 10 } });
    const round = Torpedo.Launch(42, first);
    expect(ship.SupportFor(round.Request())).toBeNull();

    const due = 10 + WEAPON_TUNING.tubes.salvoInterval_s;
    picture.tracks = [{ ...stale, mode: eTrackMode.Datum, datum: { pos: { x: 37102, y: 3 }, radius: 50 } }];
    const [second] = ship.OperateWeapons(due);
    expect(second).toMatchObject({ sourceTime: 4, rangedAt: 2, aim: { pos: { x: 37102, y: 3 }, vel: { x: 0, y: 0 }, time: due } });
    expect(ship.SupportFor(round.Request())).toBeNull();
    picture.tracks = [contact(4, { reference: 204, status: eTrackStatus.Lost, mode: eTrackMode.Lost })];
    expect(ship.OperateWeapons(due + WEAPON_TUNING.tubes.salvoInterval_s)).toHaveLength(0);
    expect(ship.Wcs.Salvo).toBeNull();
    expect(ship.Bay.Total).toBe(10);
});

function bearingTrack()
{
    return contact(4, { reference: 204, pos: null, sources: [eTrackSource.Esm],
        lastRange: -Infinity, lastUpdate: 2, bearing: Math.PI / 2, vel: { x: -6, y: 9 } });
}

test('CMD with LP rejects a bearing on the bridge and at release, even with a velocity in the record', () =>
{
    const { ship, picture } = rig();
    picture.tracks = [bearingTrack()];
    const selected = { kind: 'track', number: 4, reference: 204 } as const;
    const view = shipView(ship, null, 3);
    expect(weaponControls(view, selected)).toMatchObject({
        state: 'NO RNG', readyForTarget: 0, salvoAllowed: false,
        channelReasons: Array(4).fill(eLaunchReason.NoRange),
    });
    expect(tubeOrder(view, selected, 1)).toBeNull();
    expect(salvoOrder(view, selected)).toBeNull();
    const row = ship.PublishPicture(3).Resolve(4)!;
    const model = TorpedoCatalogue.Get('cmd', ship.blueprint.tubeSize);
    expect(LaunchChannel.Evaluate(model, row, eLaunchLock.Held, true))
        .toEqual({ reason: eLaunchReason.NoRange, canPlan: false, canRelease: false });
    expect(LaunchChannel.Evaluate(model, row, eLaunchLock.None, false).reason).toBe(eLaunchReason.NoCommand);
    expect(LaunchChannel.Evaluate({ ...model, law: eGuidanceLaw.Pursuit }, row, eLaunchLock.None, true).canRelease).toBe(true);
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, 3);
    expect(ship.OperateWeapons(4)).toHaveLength(0);
    expect(ship.Bay.Total).toBe(12);
});

test('a queued single and the rest of a salvo lose LP clearance when the point disappears', () =>
{
    const { ship, picture, track } = rig();
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 0 }, 3);
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, 3);
    ship.ApplyOrder({ kind: 'salvo', track: 4 }, 3);
    expect(ship.OperateWeapons(4)).toHaveLength(1);
    expect(ship.Wcs.Launches).toHaveLength(1);
    expect(ship.Wcs.Salvo?.pending).toEqual([2, 3]);
    picture.tracks = [bearingTrack()];
    const due = 4 + WEAPON_TUNING.tubes.salvoInterval_s;
    expect(ship.OperateWeapons(due)).toHaveLength(0);
    expect(ship.Wcs.Launches).toHaveLength(0);
    expect(ship.Wcs.Salvo).toBeNull();
    expect(ship.Bay.Total).toBe(11);
    picture.tracks = [track];
    expect(ship.OperateWeapons(due + 1)).toHaveLength(0);
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, due + 1);
    expect(ship.OperateWeapons(due + 2)).toMatchObject([{ launchNumber: 2, type: 'cmd' }]);
});

test('a restored LP round with only a bearing drifts until its assigned contact has a position', () =>
{
    const { ship, picture, track } = rig();
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 1 }, 3);
    const [shot] = ship.OperateWeapons(4);
    const initial = Torpedo.Launch(43, shot).Snapshot();
    const round = Torpedo.Restore({ ...initial, rangedAt: null, rangeHeld: false,
        aim: { time: initial.aim.time, bearing: { Angle_rad: Math.PI / 2, Rate_rad_s: null } } });
    picture.tracks = [bearingTrack()];
    ship.OperateWeapons(4.5);
    expect(ship.SupportFor(round.Request())).toBeNull();
    ship.PublishTelemetry([RoundReadout.Capture(round)]);
    round.AdvanceFlight(5, 1);
    expect(round.vel).toEqual(initial.vel);
    expect(round.deltaVLeft).toBe(initial.deltaVLeft);
    expect(round.HasSeeker).toBe(false);
    expect(round.RangeHeld).toBe(false);
    setFixtureEstimate(track, { lastUpdate: 5, lastRange: 5, publishedAt: 5 });
    picture.tracks = [track];
    ship.OperateWeapons(5);
    round.Update(5, 1, { update: ship.SupportFor(round.Request()), signatures: [], beam: null }, { ships: [], objects: [] }, () => 0);
    expect(round.RangeHeld).toBe(true);
    expect(round.aim.bearing).toBeUndefined();
    expect(round.aim.pos).toEqual(track.pos);
    round.AdvanceFlight(6, 1);
    expect(round.deltaVLeft).toBeLessThan(initial.deltaVLeft);
});

test.each(['cmd', 'sarh'] as const)('%s cannot follow a recycled T number at order, release or in flight', type =>
{
    const { ship, picture, track } = rig();
    ship.Bay.Issue({ [type]: 4 });
    ship.ApplyOrder({ kind: 'fireControl', on: true }, 2);
    const lock = { kind: 'lock', track: 4, reference: 204 } as const;
    ship.ApplyOrder(lock, 2);
    preparedSolution(ship);
    const before = ship.PublishPicture(2);
    expect(before.SupportedTarget).toBe(before.Resolve(4, 204));
    const launch = { kind: 'launch', track: 4, reference: 204 } as const;
    ship.ApplyOrder(launch, 2);
    const round = Torpedo.Launch(99, ship.OperateWeapons(2)[0]);
    expect(round.Request().trackReference).toBe(204);
    const current = Torpedo.Restore(round.Snapshot());
    const wcs = new WeaponControlSystem(ship.id, ship.blueprint.tubeSize);
    expect(wcs.SupportFor(before, current.Request(), ship.helm.s.pos)?.trackReference).toBe(204);

    ship.ApplyOrder(launch, 2);
    picture.tracks = [{ ...track, reference: 205 }];
    expect(ship.PublishPicture(3).SupportedTarget).toBeNull();
    expect(shipView(ship, null, 3).radar.fireControlReady).toBe(false);
    expect(ship.OperateWeapons(3)).toHaveLength(0);
    ship.ApplyOrder(lock, 3);
    expect(ship.PublishPicture(3).Lock).toBeNull();
    ship.ApplyOrder({ ...lock, reference: 205 }, 3);
    const after = ship.PublishPicture(3);
    expect(after.SupportedTarget?.reference).toBe(205);
    expect(wcs.SupportFor(after, current.Request(), ship.helm.s.pos)).toBeNull();
    ship.ApplyOrder(launch, 3);
    expect(ship.OperateWeapons(3)).toHaveLength(0);
    expect(before.SupportedTarget?.reference).toBe(204);
});

test('a proposed STT is useful for planning but cannot launch until the actual solution matches WPN', () => {
  const { ship } = rig();
  ship.Bay.Issue({ sarh: 4 });
  const model = TorpedoCatalogue.Get('sarh', ship.blueprint.tubeSize);
  const track = ship.PublishPicture(2).Resolve(4)!;
  expect(LaunchChannel.Evaluate(model, track, eLaunchLock.Prospective, true))
    .toEqual({ reason: eLaunchReason.NoSolution, canPlan: true, canRelease: false });
  const controls = () => weaponControls(shipView(ship, null, 2), { kind: 'track', number: 4, reference: 204 });
  ship.ApplyOrder({ kind: 'fireControl', on: true }, 2);
  ship.ApplyOrder({ kind: 'lock', track: 4 }, 2);
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
  expect(controls().salvoAllowed).toBe(false);
  expect(controls().channelReasons[0]).toBe(eLaunchReason.NoSolution);
  expect(ship.OperateWeapons(2)).toHaveLength(0);
  preparedSolution(ship);
  expect(controls().salvoAllowed).toBe(true);
  expect(controls().channelReasons[0]).toBe(eLaunchReason.Ready);
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
  expect(ship.OperateWeapons(3)).toHaveLength(1);
});

test.each([undefined, NaN, -1, 0, 0.25, 16, 256, Signature.HullRcs(KESTREL_BLUEPRINT), 4096])('a published echo cannot program a receiver opening distance (%s m²)', rcs => {
  const { ship, track } = rig();
  ship.Bay.Issue({ sarh: 4 });
  ship.ApplyOrder({ kind: 'fireControl', on: true }, 2);
  ship.ApplyOrder({ kind: 'lock', track: 4 }, 2);
  preparedSolution(ship);
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
  track.rcs = rcs;
  const [launch] = ship.OperateWeapons(3);
  const round = Torpedo.Launch(31, launch);
  const row = ship.PublishPicture(3).Resolve(4)!;
  const angle = Math.atan2(row.pos!.y - launch.pos.y, row.pos!.x - launch.pos.x);
  expect(launch.aim).toEqual({ time: 3, bearing: { Angle_rad: angle, Rate_rad_s: null } });
  expect(launch).not.toHaveProperty('rangedAt');
  expect(launch).not.toHaveProperty('openingRange_km');
  const restored = Torpedo.Restore(round.Snapshot());
  expect(restored.seekerOn).toBe(true);
  expect(restored.aim).toEqual(launch.aim);
  const packet = ship.SupportFor(restored.Request());
  expect(packet).toEqual({ ownerId: ship.id, roundId: 31, trackNumber: 4,
    trackReference: 204, angle, time: 3, observedAt: row.observedAt });
});

test('a ship relay sends one world bearing regardless of depth, parallax or contact velocity', () => {
  function shot(distance: number, transverse: number) {
    const { ship, track } = rig();
    ship.helm.s.pos = { x: 20, y: 50 };
    ship.Bay.Issue({ sarh: 1 });
    const aim = () => ({ x: ship.helm.s.pos.x + distance, y: ship.helm.s.pos.y });
    const vel = { x: 0, y: transverse };
    setFixtureEstimate(track, { pos: aim(), vel, lastUpdate: 2, publishedAt: 2 });
    ship.ApplyOrder({ kind: 'fireControl', on: true }, 2);
    ship.ApplyOrder({ kind: 'lock', track: 4, reference: 204 }, 2);
    preparedSolution(ship);
    ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
    const [launch] = ship.OperateWeapons(2);
    const round = Torpedo.Launch(31, launch);
    ship.helm.s.pos = { x: 10, y: 150 };
    setFixtureEstimate(track, { pos: aim(), vel, lastUpdate: 3, publishedAt: 3 });
    ship.PublishTelemetry([RoundReadout.Capture(round)]);
    ship.OperateWeapons(3);
    // Moving the launcher after publication cannot move the origin of this dated direction.
    ship.helm.s.pos.y += 50;
    const update = ship.SupportFor(round.Request());
    expect(update).toMatchObject({ angle: 0, observedAt: 3, time: 3 });
    round.AdvanceFlight(3, 1);
    round.Update(3, 1, { signatures: [], beam: null, update }, { ships: [], objects: [] }, () => 0);
    expect(round.aim).toStrictEqual({ time: 3, bearing: { Angle_rad: 0, Rate_rad_s: null } });
    round.AdvanceFlight(4, 1);
    expect(round.vel.y).toBe(launch.vel.y);
    round.Update(4, 1, { signatures: [], beam: null, update: null }, { ships: [], objects: [] }, () => 0);
    return { launch, update, flight: round.Snapshot() };
  }
  expect(shot(1000, -3)).toStrictEqual(shot(4000, 8));
});

test('a fixed area uses the same centre and radius for the beam, the ship and a command cue', () => {
  const { ship, picture, track } = rig();
  const datum = { pos: { x: 1250, y: -20 }, radius: 100 };
  picture.tracks = [{ ...track, mode: eTrackMode.Datum, status: eTrackStatus.Coasting, datum }];
  ship.ApplyOrder({ kind: 'fireControl', on: true }, 2);
  ship.ApplyOrder({ kind: 'lock', track: 4, reference: 204 }, 2);
  expect(lockAim(ship, 2)).toEqual({ pos: datum.pos, uncertainty: 100, along: 100, across: 100 });
  ship.ApplyOrder({ kind: 'launch', track: 4, reference: 204 }, 2);
  const [cmd] = ship.OperateWeapons(2);
  expect(cmd.aim).toMatchObject({ pos: datum.pos, vel: { x: 0, y: 0 } });
  expect(shipView(ship, null, 2).tracks[0]).toMatchObject({ pos: cmd.aim.pos, vel: cmd.aim.vel, uncertainty: 100 });
});

test('fresh bearings and the display mode cannot renew an older range, rate or reply', () => {
  const { ship, picture, track } = rig();
  picture.tracks = [{ ...track, lastUpdate: 9, lastBearing: 9, lastRange: 2, rangeHeld: false,
    radialReading: { value: -2, estimated: false, time: 3 }, replyAt: 1 }];
  const frame = ship.PublishPicture(10);
  expect(frame.Tracks[0]).toMatchObject({ observedAt: 9, rangedAt: 2, bearingAt: 9, replyAt: 1, rateAt: 3, rangeHeld: false });
  const request = { ownerId: ship.id, id: 991, type: 'cmd' as const, size: ship.blueprint.tubeSize, trackNumber: 4, trackReference: 204 };
  const control = new WeaponControlSystem(ship.id, ship.blueprint.tubeSize);
  expect(control.SupportFor(frame, request, ship.helm.s.pos)).toMatchObject({ observedAt: 9, rangedAt: 2, rangeHeld: false, time: 10 });
});

test('support is local, uses the public estimate and preserves the age of the actual observation', () => {
  const { ship, picture, track } = rig();
  const control = new WeaponControlSystem(ship.id, ship.blueprint.tubeSize);
  const request = { ownerId: ship.id, id: 991, type: 'cmd' as const, size: ship.blueprint.tubeSize, trackNumber: 4, trackReference: 204 };
  const before = ship.PublishPicture(3);
  expect(before.Tracks[0]).not.toHaveProperty('key');
  expect(Object.isFrozen(before.Tracks[0].pos)).toBe(true);
  const update = control.SupportFor(before, request, ship.helm.s.pos)!;
  expect(update).toMatchObject({ roundId: 991, observedAt: 2, rangedAt: 2, rangeHeld: true, time: 3, pos: shipView(ship, null, 3).tracks[0].pos });
  expect(update).not.toHaveProperty('homing');
  expect(control.SupportFor(before, { ...request, ownerId: 20 }, ship.helm.s.pos)).toBeNull();
  expect(control.SupportFor(before, { ...request, type: 'arm' }, ship.helm.s.pos)).toBeNull();
  expect(control.SupportFor(before, { ...request, type: 'sarh' }, ship.helm.s.pos)).toBeNull();
  picture.tracks = [];
  expect(control.SupportFor(ship.PublishPicture(4), request, ship.helm.s.pos)).toBeNull();
  setFixtureEstimate(track, { lastUpdate: 5, publishedAt: 5, pos: { x: 10, y: 11 } });
  picture.tracks = [track];
  expect(control.SupportFor(ship.PublishPicture(5), request, ship.helm.s.pos)?.pos).toEqual({ x: 10, y: 11 });
  expect(update.pos).toEqual({ x: 2001, y: 42 });
});

test('launch preserves both observation epochs without backdating the command point', () => {
  const { ship, track } = rig();
  setFixtureEstimate(track, { lastUpdate: 4, lastRange: 2, publishedAt: 4 });
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 4);
  const [shot] = ship.OperateWeapons(6);
  const round = Torpedo.Launch(5, shot);
  expect(round.SourceTime).toBe(4);
  expect(round.RangedAt).toBe(2);
  expect(round.aim.time).toBe(6);
  expect(round.aim.pos).toEqual(ship.PublishPicture(6).Resolve(4)!.pos);
});

test.each(['RF', 'IR'])('the same %s source gives identical ARM flight from a point and its bearing', channel => {
  const origin = { x: 0, y: 0 };
  const target = { x: 3500, y: 0 };
  const signatures = [at(2, target.x, target.y, channel === 'RF' ? searching() : { ir: 1 })];
  const ships = [origin, target].map((start, i) => ({ id: i ? 2 : 61, start, end: start, destroyed: false }));
  function flight(point: boolean) {
    const { ship, picture } = rig();
    ship.helm.s.pos = origin;
    ship.helm.s.vel = origin;
    ship.Bay.Issue({ arm: 1 });
    picture.tracks = [contact(4, { pos: point ? target : null, reference: 204, bearing: 0,
      lastRange: point ? 0 : -Infinity, lastUpdate: 0, sources: [eTrackSource.Esm] })];
    ship.ApplyOrder({ kind: 'launch', track: 4, reference: 204 }, 0);
    const [shot] = ship.OperateWeapons(0);
    let round = Torpedo.Launch(99, shot);
    const steps = [];
    for (let t = 0; t <= 1100 && !round.Outcome; t++) {
      round.AdvanceFlight(t, 1);
      round.Update(t, 1, { signatures, beam: null, update: null }, { ships, objects: [] }, () => { throw Error('Unexpected draw'); });
      steps.push([round.homing, round.mode, round.NavigationPhase, round.ThrustPhase, round.pos.x, round.vel.x, round.deltaVLeft]);
      if (t === 400) round = Torpedo.Restore(structuredClone(round.Snapshot()));
    }
    expect(round.Outcome?.kind).toBe('burst');
    expect(steps.some(row => row[3] === 'sprint')).toBe(true);
    return { steps, outcome: round.Outcome, cue: shot.aim };
  }
  const point = flight(true);
  const ray = flight(false);
  expect(ray.steps).toEqual(point.steps);
  expect(ray.outcome).toEqual(point.outcome);
  expect(ray.cue).toEqual(point.cue);
  expect(point.cue).not.toHaveProperty('pos');
  expect(point.cue).not.toHaveProperty('vel');
});

test.each([eEmitterKind.Radar, eEmitterKind.Seeker])('a confirmed %s can cue an ARM on bearing only, without granting a measured range', emitter => {
  const { ship, picture } = rig();
  ship.Bay.Issue({ arm: 1 });
  ship.helm.s.vel = { x: 0.2, y: -0.7 };
  picture.tracks = [contact(4, { pos: null, bearing: 0, lastUpdate: 3, emitter, sources: [eTrackSource.Esm] })];
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 3);
  const [launch] = ship.OperateWeapons(4);
  expect(launch.aim).not.toHaveProperty('pos');
  expect(launch.aim.bearing).toEqual({ Angle_rad: 0, Rate_rad_s: null });
  expect(launch.aim).not.toHaveProperty('vel');
  expect(launch.vel).toEqual(ship.helm.s.vel);
  expect(ship.PublishPicture(4).Resolve(4)?.pos).toBeNull();
});

test.each([eEmitterKind.Iff, eEmitterKind.Transponder, eEmitterKind.Equipment, eEmitterKind.Datalink])(
  'a %s bearing permits an ARM search without becoming a homing signal', emitter => {
    const { ship, picture } = rig();
    ship.Bay.Issue({ arm: 1 });
    picture.tracks = [contact(4, { pos: null, lastUpdate: 3, emitter, sources: [eTrackSource.Esm] })];
    const row = ship.PublishPicture(4).Resolve(4)!;
    expect(row.activeEmitters).toContain(emitter);
    expect(LaunchChannel.HasCue(row, eGuidanceMode.AntiRadiation)).toBe(false);
    ship.ApplyOrder({ kind: 'launch', track: 4 }, 3);
    expect(ship.OperateWeapons(4)).toMatchObject([{ type: 'arm',
      aim: { bearing: { Angle_rad: row.bearing } } }]);
  });

test.each([eTrackSource.Esm, eTrackSource.Infrared])('a queued ARM remains ready when the %s signal expires', source => {
  const { ship, picture } = rig();
  ship.Bay.Issue({ arm: 1 });
  const sensor = source === eTrackSource.Esm ? SensorTuning.esm : SensorTuning.ir;
  const acquired = 3;
  const last = acquired + 2 * sensor.update_s;
  picture.tracks = [contact(4, { pos: null, lastUpdate: acquired, sources: [source],
    emitter: source === eTrackSource.Esm ? eEmitterKind.Jammer : undefined })];
  const mode = source === eTrackSource.Esm ? eGuidanceMode.AntiRadiation : eGuidanceMode.Infrared;
  const selected = { kind: 'track', number: 4 } as const;
  const ready = (time: number) => tubeOrder(shipView(ship, null, time), selected, 0);
  expect(LaunchChannel.HasCue(ship.PublishPicture(last).Resolve(4)!, mode)).toBe(true);
  const order = ready(last);
  expect(order).toMatchObject({ track: 4, tube: 0 });
  const faded = ship.PublishPicture(last + 1).Resolve(4)!;
  expect(LaunchChannel.HasCue(faded, mode)).toBe(false);
  expect(faded.sources).toContain(source);
  expect(ready(last + 1)).toEqual(order);
  ship.ApplyOrder(order!, last);
  expect(ship.OperateWeapons(last + 1)).toMatchObject([{ type: 'arm', sourceTime: acquired }]);
  expect(ship.Bay.Total).toBe(0);
});

test.each([1, 1 / 60])('ARM follows the selected silent direction and acquires only a local return, dt %d', dt =>
{
    const { ship, picture } = rig();
    ship.Bay.Issue({ arm: 1 });
    ship.helm.s.pos = { x: 0, y: 0 };
    ship.helm.s.vel = { x: 0, y: 0 };
    picture.tracks = [{ ...bearingTrack(), sources: [], sourceSeen: {}, status: eTrackStatus.Coasting }];
    ship.ApplyOrder({ kind: 'launch', track: 4, tube: 0 }, 3);
    const shots = ship.OperateWeapons(4);
    expect(shots).toMatchObject([{ type: 'arm', trackReference: 204 }]);
    const round = Torpedo.Launch(43, shots[0]);
    const offAxis = at(88, 100, 0, searching());
    function sample(tick: number, signatures: ReturnType<typeof at>[]) {
        const time = 4 + tick * dt;
        round.AdvanceFlight(time, dt);
        round.Update(time, dt, { signatures, beam: null, update: null }, { ships: [], objects: [] },
            () => { throw new Error('No fuse draw expected'); });
    }
    sample(0, [offAxis]);
    sample(1, [offAxis]);
    expect(round.SeekerState).toBe(eGuidanceState.Search);
    expect(round.homing).toBeNull();
    expect(round.vel.x).toBeCloseTo(0, 12);
    expect(round.vel.y).toBeGreaterThan(0);
    expect(round.RangedAt).toBeNull();
    sample(2, [offAxis, at(89, 0, 500, { ir: 1 })]);
    expect(round.SeekerState).toBe(eGuidanceState.Track);
    expect(round.homing).toBe(89);
    expect(round.mode).toBe(eGuidanceMode.Infrared);
    expect(round.LastSource).toBe(eFixSource.Receiver);
    expect(round.RangedAt).toBeNull();
    sample(3, []);
    expect(round.SeekerState).toBe(eGuidanceState.Memory);
    sample(4, [at(90, 0, 500, searching())]);
    expect(round.mode).toBe(eGuidanceMode.AntiRadiation);
    expect(round.homing).toBe(90);
});

test('a salvo rechecks a lost point per fit and never propagates its old velocity', () =>
{
    const { ship, picture, track } = rig();
    ship.Bay.Issue({ cmd: 2, arm: 1, sarh: 1 },
        (['cmd', 'cmd', 'arm', 'sarh'] as const).map(load => ({ load, loaded: load, readyAt: 0 })));
    const selected = { kind: 'track', number: 4, reference: 204 } as const;
    const order = salvoOrder(shipView(ship, null, 3), selected)!;
    expect(order.ready?.filter(Boolean)).toHaveLength(3);
    ship.ApplyOrder(order, 3);
    expect(ship.OperateWeapons(4)).toMatchObject([{ type: 'cmd' }]);
    picture.tracks = [{ ...track, mode: eTrackMode.Lost, status: eTrackStatus.Lost, sources: [], supported: false }];
    const due = 4 + WEAPON_TUNING.tubes.salvoInterval_s;
    const remaining = ship.OperateWeapons(due);
    const angle = Math.atan2(40 - ship.helm.s.pos.y, 2000 - ship.helm.s.pos.x);
    expect(remaining).toMatchObject([{ type: 'arm', trackReference: 204, sourceTime: 2,
        aim: { bearing: { Angle_rad: angle, Rate_rad_s: null }, time: due } }]);
    expect(remaining[0].aim).not.toHaveProperty('pos');
    expect(remaining[0].aim).not.toHaveProperty('vel');
    expect(remaining[0]).not.toHaveProperty('rangedAt');
    expect(ship.Wcs.Salvo).toBeNull();
    expect(ship.Bay.Total).toBe(2);
});

test('ARM refuses an empty lost record or a reused number before consuming a round', () =>
{
    const { ship, picture } = rig();
    ship.Bay.Issue({ arm: 1 });
    const request = { kind: 'launch', track: 4, reference: 204, tube: 0 } as const;
    ship.ApplyOrder(request, 3);
    picture.tracks = [contact(4, { reference: 205, pos: { x: 1200, y: 300 } })];
    expect(ship.OperateWeapons(4)).toEqual([]);
    picture.tracks = [contact(4, { reference: 204, pos: null, mode: eTrackMode.Lost, status: eTrackStatus.Lost,
        bearing: 0, bearingAvailable: false, hasBearingHistory: false, sources: [] })];
    ship.ApplyOrder(request, 5);
    expect(ship.OperateWeapons(6)).toEqual([]);
    expect(ship.Bay.Total).toBe(1);
    expect(ship.Wcs.TotalLaunches).toBe(0);
});

test('an invalid observation fails before an irreversible release', () => {
  const { ship, track } = rig();
  ship.ApplyOrder({ kind: 'launch', track: 4 }, 2);
  setFixtureEstimate(track, { pos: { x: Infinity, y: 0 } });
  const model = TorpedoCatalogue.Get('cmd', ship.blueprint.tubeSize);
  expect(LaunchChannel.Evaluate(model, track, eLaunchLock.None, true))
    .toMatchObject({ canPlan: false, canRelease: false });
  expect(ship.OperateWeapons(3)).toHaveLength(0);
  expect(ship.Bay.Total).toBe(12);
  expect(ship.Wcs.TotalLaunches).toBe(0);
});
