import { expect, test } from 'vitest';
import { applyUnitConsequences, loseShip } from '../../src/sim/ship/damage';
import { eShipLoss } from '../../src/sim/ship/enums';
import { powerAvailable } from '../../src/sim/ship/units';
import { duel } from '../fixtures/weapons';

/** The ship with its generator off: no unit has power. */
function dark(open: boolean)
{
    const { player } = duel(500);
    player.transponder.Switch(open);
    player.units.energy.powerPlant.SetSwitchedOff(true);
    applyUnitConsequences(player);
    expect(powerAvailable(player.units)).toBe(false);
    return player;
}

test.each([true, false])('a power loss leaves the transponder as the captain set it (on: %s)', open =>
{
    expect(dark(open).transponder.On).toBe(open);
});

test('the transponder answers its switch without ship power, and the SOS beacon calls', () =>
{
    const ship = dark(false);
    ship.ApplyOrder({ kind: 'transponder', on: true });
    expect(ship.transponder.On).toBe(true);
    ship.ApplyOrder({ kind: 'transponder', on: false });
    expect(ship.transponder.On).toBe(false);
    ship.ApplyOrder({ kind: 'sos' });
    expect(ship.beacon.On).toBe(true);
});

test('a lost ship falls silent and stays silent', () =>
{
    const ship = dark(true);
    loseShip(ship, eShipLoss.Derelict, 0);
    ship.ApplyOrder({ kind: 'transponder', on: true });
    expect(ship.transponder.On).toBe(false);
});
