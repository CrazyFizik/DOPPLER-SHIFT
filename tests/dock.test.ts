import { expect, test } from 'vitest';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eCeresPort } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { createCeresRun } from '../src/game/sector';
import { eSide } from '../src/sim/ship/enums';
import { pdsAmmo, stockPds } from '../src/sim/ship/spaceShip';

test.each(['mount', 'reserve', 'empty'])('a PDS-only shortage (%s) starts and pays for one Ceres refit', shortage =>
{
    const { ceres, duel: { player } } = createCeresRun(undefined, 7);
    const port = eCeresPort.Khiva;
    const market = ceres.Market;
    const stock = market.Stock(port);
    const credit = market.Balance(eSide.Blue);
    const full = structuredClone(player.weapons.pds);
    const rounds = { ...player.weapons.stores };
    expect(CeresYard.NeedsStores(player)).toBe(false);
    if (shortage === 'mount') player.weapons.pds.mounts[0].ammo_s -= 0.5;
    else if (shortage === 'reserve') player.weapons.pds.reserve_s--;
    else stockPds(player, 0);
    const before = pdsAmmo(player);

    ceres.Update(1);
    expect(ceres.Service(1)?.Seconds).toBe(0);
    ceres.Update(CERES.serviceSeconds);
    expect(pdsAmmo(player)).toBe(before);
    expect(market.Stock(port)).toBe(stock);
    ceres.Update(1 + CERES.serviceSeconds);
    expect(player.weapons.pds).toEqual(full);
    expect(player.weapons.stores).toEqual(rounds);
    expect(CeresYard.NeedsStores(player)).toBe(false);
    ceres.Update(2 + CERES.serviceSeconds);
    expect(ceres.Service(2 + CERES.serviceSeconds)).toBeNull();
    expect(market.Stock(port)).toBe(stock - 1);
    expect(market.Balance(eSide.Blue)).toBe(credit - CERES.serviceCost);
});

test('a PDS-only refit cannot bypass an empty station or charge for unavailable stock', () =>
{
    const { ceres, duel: { player } } = createCeresRun(undefined, 7);
    const market = ceres.Market;
    const port = eCeresPort.Khiva;
    while (market.Stock(port)) expect(market.Service(port, eSide.Blue)).toBe(true);
    const credit = market.Balance(eSide.Blue);
    stockPds(player, 0);
    ceres.Update(1);
    ceres.Update(1 + CERES.serviceSeconds);
    expect(ceres.Service(1 + CERES.serviceSeconds)?.Stock).toBe(0);
    expect(pdsAmmo(player)).toBe(0);
    expect(market.Balance(eSide.Blue)).toBe(credit);
});
