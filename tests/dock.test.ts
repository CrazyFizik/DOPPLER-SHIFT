import { expect, test } from 'vitest';
import { CeresYard } from '../src/game/ceres/CeresYard';
import { eCeresPort } from '../src/game/ceres/enums';
import { CERES } from '../src/game/ceres/tuning';
import { createCeresRun } from '../src/game/sector';
import { eSide } from '../src/sim/ship/enums';

test.each(['mount', 'reserve', 'empty'])('a PDS-only shortage (%s) starts and pays for one Ceres refit', shortage =>
{
    const { ceres, duel: { player } } = createCeresRun(undefined, 7);
    const port = eCeresPort.Khiva;
    const market = ceres.Market;
    const stock = market.Stock(port);
    const credit = market.Balance(eSide.Blue);
    const full = player.Pds.State;
    const rounds = { ...player.Bay.Stores };
    expect(CeresYard.NeedsStores(player)).toBe(false);
    if (shortage === 'mount') player.Pds.RestoreLoad({ ...full, mounts: full.mounts.map((m, i) => i === 0 ? { ...m, ammo_s: m.ammo_s - 0.5 } : m) });
    else if (shortage === 'reserve') player.Pds.RestoreLoad({ ...full, reserve_s: full.reserve_s - 1 });
    else player.Pds.Issue(0);
    const before = player.Pds.Total;

    ceres.Update(1);
    expect(ceres.Service(1)?.Seconds).toBe(0);
    ceres.Update(CERES.serviceSeconds);
    expect(player.Pds.Total).toBe(before);
    expect(market.Stock(port)).toBe(stock);
    ceres.Update(1 + CERES.serviceSeconds);
    expect(player.Pds.State).toEqual(full);
    expect(player.Bay.Stores).toEqual(rounds);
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
    player.Pds.Issue(0);
    ceres.Update(1);
    ceres.Update(1 + CERES.serviceSeconds);
    expect(ceres.Service(1 + CERES.serviceSeconds)?.Stock).toBe(0);
    expect(player.Pds.Total).toBe(0);
    expect(market.Balance(eSide.Blue)).toBe(credit);
});
