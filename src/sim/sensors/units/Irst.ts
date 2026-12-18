import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { createIrstMemory, irCell, irFalseLaw, stepInfrared, type IrstMemory } from '../passive';
import { GhostSource } from '../GhostSource';
import { eObservationChannel } from '../enums';
import { infraredBandOf, type SensorUnitSpec } from '../sensorSuite';
import type { LookLog } from '../Look';
import type { ISensor } from './ISensor';
import type { SenseContext } from './SenseContext';

/** The infrared search and track set, with its integration between looks. */
export class Irst extends SubSystem<UnitSpec & { set: SensorUnitSpec }> implements ISensor
{
    private readonly _memory: IrstMemory = createIrstMemory();
    private readonly _ghosts = new GhostSource(eObservationChannel.Infrared, 2);

    /** The IRST's ghosts, which the contact picture follows as sources of their own. */
    public get Ghosts(): GhostSource
    {
        return this._ghosts;
    }

    /** The integration kept between looks. */
    public get Memory(): IrstMemory
    {
        return this._memory;
    }

    /** This tick's looks, on the IRST sample interval only. */
    public Observe(context: SenseContext, _time: number, _dt: number, log: LookLog): void
    {
        if (!context.SampleIr)
        {
            return;
        }
        log.Configure(eObservationChannel.Infrared, irCell());
        stepInfrared(context.Own, context.Others, context.IrstEffectiveness, context.Random(eStreamPurpose.Ir), this._memory, log, context.Bodies,
            infraredBandOf(this.spec.set));
        if (context.IrstEffectiveness <= 0)
        {
            this._ghosts.Clear();
            return;
        }
        const from = log.Looks.length;
        const ghostRandom = context.Random(eStreamPurpose.Ghost);
        // The staring array looks everywhere every sample: its ghosts are drawn from its noise law.
        this._ghosts.Observe(log, from, context.Own, [irFalseLaw(context.Own)], () => true, ghostRandom);
    }

    /** Drop the integration: no CMS keeps it. */
    public Forget(): void
    {
        this._memory.spots.clear();
    }

    public override copy(): Irst
    {
        return this.copyStateTo(new Irst(this.spec));
    }
}
