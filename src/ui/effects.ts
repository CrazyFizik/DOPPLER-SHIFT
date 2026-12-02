// Bridge effects: a frame flash on hits and damage, and detonation bursts on the plot. Bursts mark
// only what the bridge would see anyway: our own torpedoes ending and hostile rounds reaching us.
import type { CombatFeedbackEntry } from '../game/combatFeedback';
import { worldToScreen, type Camera } from '../render/camera';
import type { Vec2 } from '../sim/vec';
import type { Torpedo } from '../sim/weapons/torpedo';

const FLASH_KINDS: Partial<Record<CombatFeedbackEntry['kind'], string>> = {
  hit: 'hit', damage: 'damage', defence: 'defence', 'launch-warning': 'warning', 'seeker-warning': 'warning',
};

interface Burst { pos: Vec2; born: number; hostile: boolean }

const BURST_MS = 1_600;

export function createBridgeEffects(app: HTMLElement) {
  const flash = document.createElement('div');
  flash.id = 'fx-flash';
  flash.setAttribute('aria-hidden', 'true');
  app.append(flash);
  let lastId = -1;
  let known = new Map<number, Torpedo>();
  const bursts: Burst[] = [];

  function trigger(kind: string): void {
    flash.dataset.kind = kind;
    flash.classList.remove('on');
    void flash.offsetWidth; // restart the animation
    flash.classList.add('on');
  }

  return {
    /** New combat reports flash the frame; the strongest one of a frame wins. */
    feedback(entries: readonly CombatFeedbackEntry[]): void {
      const last = entries.at(-1);
      if (!last || last.id <= lastId) return;
      let kind: string | undefined;
      for (const entry of entries) {
        if (entry.id <= lastId) continue;
        const candidate = FLASH_KINDS[entry.kind];
        if (candidate && (kind === undefined || candidate === 'damage')) kind = candidate;
      }
      lastId = last.id;
      if (kind) trigger(kind);
    },
    /**
     * Rounds that left the encounter since the last frame become bursts where they were last seen,
     * except those that disarmed without one.
     */
    torpedoes(rounds: readonly Torpedo[], ownId: number, now: number, disarmed: readonly number[] = []): void {
      const next = new Map<number, Torpedo>();
      for (const round of rounds) next.set(round.id, round);
      for (const [id, round] of known) {
        if (next.has(id) || disarmed.includes(id)) continue;
        const ours = round.ownerId === ownId;
        if (ours || round.homing === ownId) bursts.push({ pos: { ...round.pos }, born: now, hostile: !ours });
      }
      known = new Map([...next].map(([id, round]) => [id, { ...round, pos: { ...round.pos } }]));
      while (bursts.length > 0 && now - bursts[0].born > BURST_MS) bursts.shift();
    },
    /** Expanding phosphor rings over the navigation plot. */
    drawBursts(ctx: CanvasRenderingContext2D, cam: Camera, now: number): void {
      if (bursts.length === 0) return;
      ctx.save();
      for (const burst of bursts) {
        const age = (now - burst.born) / BURST_MS;
        if (age < 0 || age > 1) continue;
        const at = worldToScreen(cam, burst.pos);
        const color = burst.hostile ? '255, 110, 90' : '184, 255, 106';
        ctx.globalAlpha = 1 - age;
        ctx.strokeStyle = `rgb(${color})`;
        ctx.shadowColor = `rgb(${color})`;
        ctx.shadowBlur = 12;
        ctx.lineWidth = 2;
        for (const scale of [1, 0.55]) {
          ctx.beginPath();
          ctx.arc(at.x, at.y, 6 + 34 * age * scale, 0, 2 * Math.PI);
          ctx.stroke();
        }
        if (age < 0.25) {
          ctx.fillStyle = `rgb(${color})`;
          ctx.globalAlpha = 1 - age * 4;
          ctx.beginPath();
          ctx.arc(at.x, at.y, 5, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
      ctx.restore();
    },
  };
}
