import { expect, test, vi } from 'vitest';
import { CivilCaptain } from '../../../src/game/ceres/CivilCaptain';
import { FerryService, LaneTraffic } from '../../../src/sim/ai/traffic';
import { eCategory, eDefenceReason, eStandardIdentity } from '../../../src/sim/sensors/enums';
import { RadarControls } from '../../../src/sim/sensors/units/RadarControls';
import { PlayerHelm, type Controller, type Order, type SpaceShip } from '../../../src/sim/ship/spaceShip';
import { target } from '../../fixtures/defence';
import { fixture } from '../../fixtures/hunter';

const wide = 12_000;
const near = RadarControls.MinimumRange_km;
const first = target(7, 40, { category: undefined, reason: eDefenceReason.Unclassified });

function watch()
{
    const { captain, ship } = fixture();
    // The threat can appear between two scheduled decisions.
    captain.orders(ship, 1);
    ship.ApplyOrder({ kind: 'radar', on: true });
    ship.ApplyOrder({ kind: 'radarRange', km: wide });
    const returns = vi.spyOn(ship.Cms, 'Defence', 'get').mockReturnValue([first]);
    return { captain, ship, returns };
}

function dial(controller: Controller, ship: SpaceShip, dt = 1): Order[]
{
    const orders = controller.orders(ship, dt).filter(o => o.kind === 'radarRange');
    for (const order of orders) ship.ApplyOrder(order);
    return orders;
}

test.each([1, 1 / 60])('a captain can request quick looks before TEN at step %f and return to the previous range', dt =>
{
    const { captain, ship, returns } = watch();
    expect(dial(captain, ship, dt)).toEqual([{ kind: 'radarRange', km: near }]);
    expect(ship.Pds.Firing).toBe(false);
    expect(ship.sensors.radar.range_km).toBe(near);
    const branch = captain.Clone();
    returns.mockReturnValue([target(7), target(8)]);
    expect(dial(captain, ship, dt)).toEqual([]);
    returns.mockReturnValue([target(8)]);
    expect(dial(captain, ship, dt)).toEqual([]);
    returns.mockReturnValue([]);
    expect(dial(captain, ship, dt)).toEqual([{ kind: 'radarRange', km: wide }]);
    expect(dial(captain, ship, dt)).toEqual([]);
    ship.ApplyOrder({ kind: 'radarRange', km: near });
    expect(dial(branch, ship, dt)).toEqual([{ kind: 'radarRange', km: wide }]);
});

test('a stale, friendly, distant, identified non-ordnance or receding echo cannot take the search set', () =>
{
    const { captain, ship, returns } = watch();
    returns.mockReturnValue([
        target(1, 40, { reason: eDefenceReason.Stale }),
        target(2, 40, { reason: eDefenceReason.Friendly, identity: eStandardIdentity.Friend }),
        target(3, ship.Pds.Range + 1),
        target(4, 40, { number: 4, reason: eDefenceReason.Other, category: eCategory.Vessel }),
        target(5, 40, { reason: eDefenceReason.NoClosure, radial: 1, closure: null }),
        target(6, 40, { reason: eDefenceReason.NoRange, range: null }),
    ]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([target(7, ship.Pds.Range, { reason: eDefenceReason.NoClosure, radial: null, closure: null })]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: near }]);
    returns.mockReturnValue([target(7, 40, { reason: eDefenceReason.Other })]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([target(7, 40, { number: 7, reason: eDefenceReason.Other })]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
});

test('a provisional debris guess cannot cancel the remaining visits in TEN', () =>
{
    const { captain, ship, returns } = watch();
    const tentative = target(8, 40, { reason: eDefenceReason.Other, category: eCategory.Debris });
    returns.mockReturnValue([tentative]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: near }]);
    returns.mockReturnValue([{ ...tentative, range: ship.Pds.Range + 1 }]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([{ ...tentative, number: 8 }]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
});

test('a gap in firing authority can retain an active search only on the same ranging hold', () =>
{
    const { captain, ship, returns } = watch();
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: near }]);
    const between = target(7, 40, { number: 1, reason: eDefenceReason.Stale, rangeHeld: true });
    returns.mockReturnValue([between]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([{ ...between, reference: 8 }]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
    returns.mockReturnValue([between]);
    expect(dial(captain, ship)).toEqual([]);
});

test('an inbound round corrected just outside mount range still needs the short sweep', () =>
{
    const { captain, ship, returns } = watch();
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: near }]);
    returns.mockReturnValue([target(7, ship.Pds.Range + 1, { number: 12 })]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([target(7, near + 1, { number: 12 })]);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
});

test('a quiet set, a disabled mount and loss of the computer leave no automatic short search', () =>
{
    const { captain, ship } = watch();
    ship.ApplyOrder({ kind: 'radar', on: false });
    expect(captain.orders(ship, 1)).toEqual([]);
    ship.ApplyOrder({ kind: 'radar', on: true });
    ship.Pds.SetSwitchedOff(true);
    expect(dial(captain, ship)).toEqual([]);
    ship.Pds.SetSwitchedOff(false);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: near }]);
    ship.Cms.SetSwitchedOff(true);
    expect(dial(captain, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
});

test('only AI helms borrow RANGE and a preset short search stays short', () =>
{
    const { captain, ship, returns } = watch();
    const player = new PlayerHelm();
    const route: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 0, y: 0 }, { x: 200, y: 0 }];
    expect(dial(player, ship)).toEqual([]);
    const traffic = [new CivilCaptain().Helm, new FerryService(route), new LaneTraffic(route, 2, () => 0)];
    for (const helm of traffic)
    {
        returns.mockReturnValue([first]);
        expect(dial(helm, ship)).toEqual([{ kind: 'radarRange', km: near }]);
        returns.mockReturnValue([]);
        expect(dial(helm, ship)).toEqual([{ kind: 'radarRange', km: wide }]);
    }
    ship.ApplyOrder({ kind: 'radarRange', km: near });
    returns.mockReturnValue([first]);
    expect(dial(captain, ship)).toEqual([]);
    returns.mockReturnValue([]);
    expect(dial(captain, ship)).toEqual([]);
    expect(ship.sensors.radar.range_km).toBe(near);
});
