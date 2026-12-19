import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import { eBroadcastRole, eEmitterKind, eObservationChannel } from '../enums';
import { esmCell, esmFalseLaw, esmReflections, stepEsm } from '../passive';
import { GhostSource } from '../GhostSource';
import { directionFinderOf, type SensorUnitSpec } from '../sensorSuite';
import type { LookLog } from '../Look';
import type { ISensor } from './ISensor';
import type { SenseContext } from './SenseContext';

/** Radar warning receiver: what other ships are doing to us right now. */
export interface Rwr {
    /** The last passive receiver sample heard a radar other than a chart beacon. */
    radarSignal: boolean;
    /** At least one STT beam is holding us without guidance. */
    lock: boolean;
    /** At least one ICW beam is illuminating us for a semi-active round. */
    launch: boolean;
    /** Local contacts uniquely associated with STT and ICW. A warning needs no identified contact. */
    lockReferences: readonly number[];
    launchReferences: readonly number[];
    /** A torpedo's own radar seeker is homing on us. */
    seeker: boolean;
    /** World bearings (radians) from us to each radar holding a LOCK on us without illuminating: the receiver hears its direction. */
    lockBearings: number[];
    /** World bearings (radians) from us to each radar illuminating us for a semi-active torpedo. */
    launchBearings: number[];
    /** World bearings (radians) from us to each torpedo seeker homing on us. */
    seekerBearings: number[];
}

/**
 * The ESM receiver samples emissions at their received margins and reports bearings.
 * Its radar warning receiver is part of it.
 */
export class EsmReceiver extends SubSystem<UnitSpec & { set: SensorUnitSpec }> implements ISensor
{
    private readonly _rwr: Rwr = {
        radarSignal: false, lock: false, launch: false, seeker: false,
        lockBearings: [], launchBearings: [], lockReferences: [], launchReferences: [], seekerBearings: [],
    };

    /** The radar warning receiver's state; the encounter's warning pass writes it. */
    public get Rwr(): Rwr
    {
        return this._rwr;
    }

    /**
     * This tick's intercepts, on the ESM sample interval only. The sample also tells the RWR whether
     * it heard a radar that is not a chart beacon.
     */
    private readonly _ghosts = new GhostSource(eObservationChannel.Esm, 3);

    /** The ESM's ghost lines, which the contact picture follows as sources of their own. */
    public get Ghosts(): GhostSource
    {
        return this._ghosts;
    }

    public Observe(context: SenseContext, _time: number, _dt: number, log: LookLog): void
    {
        if (context.EsmScale <= 0)
        {
            this._ghosts.Clear();
            this._rwr.radarSignal = false;
            return;
        }
        if (!context.SampleEsm)
        {
            return;
        }
        const df = directionFinderOf(this.spec.set);
        log.Configure(eObservationChannel.Esm, esmCell(df));
        const emissions = stepEsm(context.Own, context.Others, context.EsmScale, context.Random(eStreamPurpose.Esm), log, context.Bodies, df);
        const from = log.Looks.length;
        const ghostRandom = context.Random(eStreamPurpose.Ghost);
        esmReflections(context.Own, context.Others, context.EsmScale, ghostRandom, log, context.Bodies, df);
        this._ghosts.Observe(log, from, context.Own, [esmFalseLaw(context.Own, df)], () => true, ghostRandom);
        this._rwr.radarSignal = emissions.some(plot => (plot.emitter === eEmitterKind.Radar || plot.emitter === eEmitterKind.FireControl)
            && plot.broadcastRole !== eBroadcastRole.Nav);
    }

    public override copy(): EsmReceiver
    {
        return this.copyStateTo(new EsmReceiver(this.spec));
    }
}
