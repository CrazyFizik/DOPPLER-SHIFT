import type { Vec2 } from '../../src/sim/vec';
import type { Aim, DatedAim, DatedPoint } from '../../src/sim/weapons/guidance/AimPoint';
import { GuidanceFactory } from '../../src/sim/weapons/guidance/GuidanceFactory';
import { FlightControl, type IFlightCommand } from '../../src/sim/weapons/torpedo/FlightControl';
import type { RoundState } from '../../src/sim/weapons/torpedo/RoundState';
import type { TorpedoBlueprint } from '../../src/sim/weapons/catalog/TorpedoBlueprint';
import { TorpedoCatalogue } from '../../src/sim/weapons/catalog/TorpedoCatalogue';

type Fit = Pick<TorpedoBlueprint, 'law' | 'navigationConstant' | 'motor'>;

/** Narrow the union at a test boundary that requires a command point. */
export function point(aim: DatedAim): DatedPoint {
  if (aim.bearing) throw new Error('Expected a command point');
  return aim;
}

export function direction(angle = 0, time = 0) {
  return { time, bearing: { Angle_rad: angle, Rate_rad_s: null } };
}

/** One independent sample with a fresh law. Live rounds retain the fitted computer across steps. */
export function flightCommand(round: Readonly<RoundState>, aim: Aim, dt: number, fit: Fit): IFlightCommand {
  return FlightControl.Command(round, aim, dt, fit.motor, round.terminalBearing_rad, GuidanceFactory.Create(fit));
}

export function guidance(round: Readonly<RoundState>, aim: Aim, dt: number,
  fit: Fit = TorpedoCatalogue.ForRound(round)): Vec2 {
  return flightCommand(round, aim, dt, fit).Acceleration;
}
