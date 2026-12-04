import { ePowerState } from '../sim/ship/enums';

// A display with no power: the NAV plot and the WPN scope go dark while the ship has none, and one
// big framed word pulses in the middle until the power is back (the word alone: no extra text). SCRAM (the drive reactor down: no
// thrust, no power) is the most dangerous state and burns red; POWER DOWN (the power plant lost)
// burns orange. powerState() already puts a SCRAM ahead of a POWER DOWN.

const DARK = '#020403';
const LOSS = {
  [ePowerState.Scram]: { word: 'SCRAM', color: '255, 59, 48' },
  [ePowerState.Down]: { word: 'POWER DOWN', color: '255, 140, 0' },
} as const;
/** One pulse of the warning, ms. */
const PULSE_MS = 1_000;

export function drawPowerLoss(ctx: CanvasRenderingContext2D, width: number, height: number, power: Exclude<ePowerState, ePowerState.On>,
  now = performance.now()): void {
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, width, height);
  const loss = LOSS[power];
  const size = Math.max(28, Math.min(width / (loss.word.length * 0.75), height * 0.16));
  const pulse = 0.65 + 0.35 * Math.cos(2 * Math.PI * (now % PULSE_MS) / PULSE_MS);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${size}px ui-monospace, monospace`;
  const wordWidth = ctx.measureText(loss.word).width;
  const padX = size * 0.45;
  const padY = size * 0.3;
  const boxWidth = wordWidth + 2 * padX;
  const boxHeight = size + 2 * padY;
  const x = width / 2 - boxWidth / 2;
  const y = height / 2 - boxHeight / 2;
  ctx.shadowColor = `rgba(${loss.color}, ${pulse})`;
  ctx.shadowBlur = size * 0.4;
  ctx.strokeStyle = `rgba(${loss.color}, ${pulse})`;
  ctx.lineWidth = Math.max(3, size * 0.07);
  ctx.strokeRect(x, y, boxWidth, boxHeight);
  ctx.fillStyle = `rgba(${loss.color}, ${0.5 + 0.5 * pulse})`;
  ctx.fillText(loss.word, width / 2, height / 2);
  ctx.restore();
}
