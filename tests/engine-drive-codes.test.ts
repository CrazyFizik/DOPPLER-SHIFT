import { describe, expect, it } from 'vitest';
import engines from '../data/engines.json';
import { SHIPS } from '../src/sim/blueprints';
import { eDriveCode, ePropulsionCycle } from '../src/sim/ship/enums';

// The Atomic Rockets Drive Table files nuclear salt water under the open-cycle gas core and
// codes pulsed fusion as PULSE, steady fusion as FUSION.
const codesByCycle: Record<ePropulsionCycle, readonly eDriveCode[]> = {
    [ePropulsionCycle.NuclearSolid]: [eDriveCode.NtrSolid],
    [ePropulsionCycle.NuclearLiquid]: [eDriveCode.NtrLiquid],
    [ePropulsionCycle.NuclearVapor]: [eDriveCode.NtrVapor],
    [ePropulsionCycle.NuclearOpen]: [eDriveCode.NtrGasOpen],
    [ePropulsionCycle.NuclearClosed]: [eDriveCode.NtrGasClosed],
    [ePropulsionCycle.NuclearSaltWater]: [eDriveCode.NtrGasOpen],
    [ePropulsionCycle.Fusion]: [eDriveCode.Fusion, eDriveCode.Pulse],
};

describe('drive codes', () =>
{
    it('match each engine cycle', () =>
    {
        for (const engine of Object.values(engines))
            expect(codesByCycle[engine.cycle as ePropulsionCycle]).toContain(engine.driveCode);
    });

    it('reach every fitted main drive', () =>
    {
        for (const ship of Object.values(SHIPS))
            expect(Object.values(eDriveCode)).toContain(ship.thruster.engine.driveCode);
    });
});
