import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { stepPassiveRadar } from '../passive';
import type { LookLog } from '../Look';
import type { SensorUnitSpec } from '../sensorSuite';
import type { ISensor } from './ISensor';
import type { SenseContext } from './SenseContext';

/** The passive coherent location receiver: bistatic plots from other ships' radars. */
export class PclReceiver extends SubSystem<UnitSpec & { set: SensorUnitSpec }> implements ISensor
{
    /** This tick's bistatic looks; a direct pulse is matched against the CMS's ranged tracks. */
    public Observe(context: SenseContext, time: number, dt: number, log: LookLog): void
    {
        stepPassiveRadar(context.Own, context.Others, context.PclEffectiveness, dt, context.Random(eStreamPurpose.Passive),
            context.Ship.sensors.contacts.Records, time, this.spec.set.directReceiver, log, context.Bodies);
    }

    public override copy(): PclReceiver
    {
        return this.copyStateTo(new PclReceiver(this.spec));
    }
}
