import { KESTREL_BLUEPRINT } from '../../sim/blueprints';
import { eFlightModelId } from '../../sim/flight/enums';
import { flightDeltaV, flightMassTonnes, type FlightState } from '../../sim/ship/flightState';
import type { IFlightReadout, ITargetVelocity } from './IFlightReadout';

/** Reads our own flight for HELM, the WPN scope and ENG. */
export class FlightReadout
{
    private constructor() {}

    public static Read(flight: FlightState, target: ITargetVelocity | null): IFlightReadout
    {
        // Jet power F·Ve/2: kN·km/s is MW, a thousand of them a GW.
        const { thrust_kN: thrust, exhaustVelocity_kms: exhaust } = KESTREL_BLUEPRINT.thruster.engine;
        const full = thrust * exhaust / 2000;
        const verniers = flight.model === eFlightModelId.M7 || flight.model === eFlightModelId.M8;
        return {
            Mass_t: flightMassTonnes(flight),
            DeltaV_kms: flightDeltaV(flight),
            FullDeltaV_kms: flightDeltaV(flight, KESTREL_BLUEPRINT.propellant.capacity_t),
            Accel_kms2: flight.accel,
            MainAccel_kms2: flight.flight.propulsion.accelNow(flight.s.propellant),
            Power_GW: flight.thrust * flight.exhaustFactor * full,
            FullPower_GW: full,
            Target: target,
            Verniers: verniers ? { Translation: flight.rcsTranslation, Torque: flight.rcsTorque } : null,
        };
    }

    public static TurnRate(radiansPerSecond: number): string
    {
        const speed = (Math.abs(radiansPerSecond) * 180 / Math.PI).toFixed(2);
        if (speed === '0.00') return '0.00 °/S';
        return `${speed} °/S ${radiansPerSecond < 0 ? 'CW' : 'CCW'}`;
    }
}
