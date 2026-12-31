import { Palette } from '../game/Palette';
import { Typeface } from './Typeface';
import { ePowerState } from '../sim/ship/enums';

// A display with no power: the NAV plot and the WPN scope go dark while the ship has none, and one
// big framed word pulses in the middle until the power is back. SCRAM (the drive reactor down: no
// thrust, no power) is the most dangerous state: red and quick. POWER DOWN (the power plant lost, the
// drive still works) is amber and slow. powerState() already puts a SCRAM ahead of a POWER DOWN.

/** `pulse_ms`: one pulse of the word. */
const LOSS = {
  [ePowerState.Scram]: { word: 'SCRAM', ink: 'red', pulse_ms: 1_000 },
  [ePowerState.Down]: { word: 'POWER DOWN', ink: 'amber', pulse_ms: 2_500 },
} as const;

export function drawPowerLoss(ctx: CanvasRenderingContext2D, width: number, height: number, power: Exclude<ePowerState, ePowerState.On>,
  now = performance.now()): void {
  ctx.fillStyle = Palette.Ground;
  ctx.fillRect(0, 0, width, height);
  const loss = LOSS[power];
  const color = Palette.Inks[loss.ink];
  const size = Math.max(28, Math.min(width / (loss.word.length * 0.75), height * 0.16));
  const pulse = 0.65 + 0.35 * Math.cos(2 * Math.PI * (now % loss.pulse_ms) / loss.pulse_ms);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = Typeface.Of(size, true);
  const wordWidth = ctx.measureText(loss.word).width;
  const padX = size * 0.45;
  const padY = size * 0.3;
  const boxWidth = wordWidth + 2 * padX;
  const boxHeight = size + 2 * padY;
  const x = width / 2 - boxWidth / 2;
  const y = height / 2 - boxHeight / 2;
  ctx.shadowColor = Palette.Fade(color, pulse);
  ctx.shadowBlur = size * 0.4;
  ctx.strokeStyle = Palette.Fade(color, pulse);
  ctx.lineWidth = Math.max(3, size * 0.07);
  ctx.strokeRect(x, y, boxWidth, boxHeight);
  ctx.fillStyle = Palette.Fade(color, 0.5 + 0.5 * pulse);
  ctx.fillText(loss.word, width / 2, height / 2);
  ctx.restore();
}
