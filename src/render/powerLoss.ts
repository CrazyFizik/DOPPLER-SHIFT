// A display with no power: the NAV plot and the WPN scope go dark while the ship has none (a
// reactor SCRAM or the power plant down) and say why in dim type, until the power is back.
import type { PowerState } from '../sim/ship/units';

const DARK = '#020403';
const TEXT = '#5a2a22';

export function drawPowerLoss(ctx: CanvasRenderingContext2D, width: number, height: number, power: Exclude<PowerState, 'on'>): void {
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.fillStyle = TEXT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 15px ui-monospace, monospace';
  ctx.fillText(power === 'scram' ? 'REACTOR SCRAM · NO POWER' : 'POWER DOWN · NO POWER', width / 2, height / 2);
  ctx.restore();
}
