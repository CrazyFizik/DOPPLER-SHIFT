import type { ShipView } from '../sim/ship/view';

/** When the propellant left deserves a colour. One rule for every readout of ΔV. */
export class FuelReserve
{
    /** Under half the tank the way home is no longer certain. */
    private static readonly LowShare = 0.5;

    public static Low(view: ShipView): boolean
    {
        return !FuelReserve.Empty(view) && view.own.propellant < FuelReserve.LowShare * view.propellantCapacity;
    }

    /** The way home is an SOS. */
    public static Empty(view: ShipView): boolean
    {
        return view.own.propellant === 0;
    }
}
