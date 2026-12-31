import { TorpedoComponent } from './TorpedoComponent';
import { length, scale, type Vec2 } from '../../vec';
import { eThrustPhase, eTorpedoComponent } from '../enums';
import type { IFlightCommand } from './FlightControl';
import type { PropellantTank } from './PropellantTank';
import type { TorpedoBlueprint } from '../catalog/TorpedoBlueprint';

/** The motor limits thrust. The tank alone debits the delivered impulse. */
export class TorpedoMotor extends TorpedoComponent
{
    private readonly _model: TorpedoBlueprint['motor'];
    private _throttle: number;
    private _phase: eThrustPhase;

    public constructor(model: TorpedoBlueprint['motor'], throttle: number, phase = eThrustPhase.Coast)
    {
        super(eTorpedoComponent.Motor);
        if (!Number.isFinite(throttle) || throttle < 0 || throttle > 1) throw new RangeError('Invalid torpedo throttle');
        if (!Object.values(eThrustPhase).includes(phase)) throw new RangeError('Invalid torpedo thrust phase');
        this._phase = phase;
        this._model = model;
        this._throttle = throttle;
    }

    /** Last interval's forward task. A coast with a non-zero throttle is a course correction. */
    public get Phase(): eThrustPhase { return this._phase; }
    public get Burning(): boolean { return this._throttle > 0; }
    /** Fraction of the full impulse actually delivered over the last interval, including tank clipping. */
    public get Throttle(): number { return this._throttle; }

    public override Fail(): void
    {
        super.Fail();
        this._throttle = 0;
        this._phase = eThrustPhase.Coast;
    }

    public Burn(command: IFlightCommand, tank: PropellantTank, time: number, dt: number): Vec2
    {
        // Every interval updates the tank's draw record, including a coast after failure.
        const acceleration = this.Failed ? { x: 0, y: 0 } : command.Acceleration;
        const magnitude = length(acceleration);
        const demand = magnitude * dt;
        const capacity = this._model.accel_kms2 * dt;
        const spend = tank.Draw(Math.min(demand, capacity), time);
        this._phase = this.Failed ? eThrustPhase.Coast : command.Phase;
        this._throttle = spend / capacity;
        return magnitude > 0 ? scale(acceleration, spend / demand) : acceleration;
    }
}
