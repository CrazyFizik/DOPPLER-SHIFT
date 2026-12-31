import type { TrackForecast } from '../sim/rollingTrack';
import type { FlightState } from '../sim/ship/flightState';
import { length } from '../sim/vec';
import { forecastTargetVelocity } from './plotForecast';

type TargetVelocity = ReturnType<typeof forecastTargetVelocity>;

/** TV, the velocity the autopilot takes the ship to. It walks the whole preview, so it looks again only when the preview has changed. */
export class TargetForecast
{
    private _shown = '';
    private _target: TargetVelocity = null;

    public Read(flight: FlightState, forecast: TrackForecast<FlightState>): TargetVelocity
    {
        // A course order names its velocity. Any other order shows it in the flown preview.
        if (flight.course) return { velocity: flight.course, speedingUp: length(flight.course) > length(flight.s.vel), open: false };
        if (flight.orderKind === 'coast') return null;
        const { points, stopped } = forecast;
        const shown = [flight.version, points.length, points[0]?.tick, points.at(-1)?.tick, stopped].join();
        if (shown !== this._shown)
        {
            this._shown = shown;
            this._target = forecastTargetVelocity(points, length(flight.s.vel), flight.dt, stopped);
        }
        return this._target;
    }
}
