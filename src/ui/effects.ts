// Bridge effects: a frame flash on hits and damage, and detonation bursts on the plot. Bursts mark
// only what the bridge would see anyway: our own torpedoes ending and hostile rounds reaching us.
import type { CombatFeedbackEntry } from '../game/combatFeedback';
import { worldToScreen, type Camera } from '../render/camera';
import type { Vec2 } from '../sim/vec';
import type { ReactorBlast } from '../sim/ship/encounter';
import type { Torpedo } from '../sim/weapons/torpedo';
import type { TorpedoDetonation } from '../sim/weapons/fuse';
import { HIT_EFFECTS } from './hitEffects';

const FLASH_KINDS: Partial<Record<CombatFeedbackEntry['kind'], string>> = {
  hit: 'hit', damage: 'damage', defence: 'defence', 'launch-warning': 'warning', 'seeker-warning': 'warning',
};

interface Burst { pos: Vec2; born: number; hostile: boolean; blast?: boolean }

const BURST_MS = 1_600;
/** A reactor blast lasts longer and grows far wider than a warhead's burst. */
const BLAST_MS = 4_000;

export function createBridgeEffects(app: HTMLElement) {
  const flash = document.createElement('div');
  flash.id = 'fx-flash';
  flash.setAttribute('aria-hidden', 'true');
  app.append(flash);
  let lastId = -1;
  let known = new Map<number, Torpedo>();
  let detonationsSeen = new Set<number>();
  const blastsSeen = new Set<number>();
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
     * Physical bursts use their simulation event positions, including rounds born between frames.
     * Other vanished rounds retain the interception effect at their last seen position.
     */
    torpedoes(rounds: readonly Torpedo[], ownId: number, now: number, disarmed: readonly number[] = [],
      detonations: readonly TorpedoDetonation[] = []): void {
      const next = new Map<number, Torpedo>();
      for (const round of rounds) next.set(round.id, round);
      const detonated = new Set(detonations.map(event => event.id));
      for (const event of detonations) {
        if (detonationsSeen.has(event.id)) continue;
        const ours = event.ownerId === ownId;
        if (ours || event.homing === ownId) bursts.push({ pos: { ...event.pos }, born: now, hostile: !ours });
      }
      detonationsSeen = detonated;
      for (const [id, round] of known) {
        if (next.has(id) || disarmed.includes(id) || detonated.has(id)) continue;
        const ours = round.ownerId === ownId;
        if (ours || round.homing === ownId) bursts.push({ pos: { ...round.pos }, born: now, hostile: !ours });
      }
      known = new Map([...next].map(([id, round]) => [id, { ...round, pos: { ...round.pos } }]));
      while (bursts.length > 0 && now - bursts[0].born > (bursts[0].blast ? BLAST_MS : BURST_MS)) bursts.shift();
    },
    /** A drive reactor going up: a big white-hot burst where it was, if our IRST saw the flash (or it was us). */
    blasts(list: readonly ReactorBlast[], ownId: number, now: number): void {
      for (const blast of list) {
        if (blastsSeen.has(blast.shipId)) continue;
        blastsSeen.add(blast.shipId);
        if (blast.SeenBy(ownId)) bursts.push({ pos: { ...blast.pos }, born: now, hostile: false, blast: true });
      }
    },
    /** Expanding phosphor rings over the navigation plot. */
    drawBursts(ctx: CanvasRenderingContext2D, cam: Camera, now: number): void {
      if (bursts.length === 0) return;
      ctx.save();
      for (const burst of bursts) {
        const age = (now - burst.born) / (burst.blast ? BLAST_MS : BURST_MS);
        if (age < 0 || age > 1) continue;
        const at = worldToScreen(cam, burst.pos);
        if (burst.blast) {
          // A reactor: a white core, then an orange shell racing outward.
          ctx.globalAlpha = 1 - age;
          ctx.shadowColor = 'rgb(255, 200, 140)';
          ctx.shadowBlur = 24;
          ctx.strokeStyle = 'rgb(255, 170, 90)';
          ctx.lineWidth = 3;
          for (const scale of [1, 0.7, 0.4]) {
            ctx.beginPath();
            ctx.arc(at.x, at.y, 10 + 140 * age * scale, 0, 2 * Math.PI);
            ctx.stroke();
          }
          if (age < 0.4) {
            ctx.fillStyle = 'rgb(255, 250, 235)';
            ctx.globalAlpha = 1 - age * 2.5;
            ctx.beginPath();
            ctx.arc(at.x, at.y, 14 * (1 - age), 0, 2 * Math.PI);
            ctx.fill();
          }
          continue;
        }
        const color = burst.hostile ? '255, 110, 90' : '184, 255, 106';
        const ms = now - burst.born;
        ctx.strokeStyle = `rgb(${color})`;
        ctx.fillStyle = `rgb(${color})`;
        ctx.shadowColor = `rgb(${color})`;
        // Shockwave: two rings racing out and fading.
        if (HIT_EFFECTS.shockwave) {
          ctx.globalAlpha = 1 - age;
          ctx.shadowBlur = 12;
          ctx.lineWidth = 2;
          for (const scale of [1, 0.55]) {
            ctx.beginPath();
            ctx.arc(at.x, at.y, 6 + 34 * age * scale, 0, 2 * Math.PI);
            ctx.stroke();
          }
        }
        // Debris: six to ten sparks on fixed headings (from the burst's place), flying out and fading.
        if (HIT_EFFECTS.debris) {
          ctx.shadowBlur = 4;
          ctx.lineWidth = 1.5;
          ctx.globalAlpha = 1 - age;
          const seed = Math.abs(Math.sin(burst.pos.x * 12.9898 + burst.pos.y * 78.233) * 43758.5453);
          const sparks = 6 + Math.floor((seed % 1) * 5);
          for (let i = 0; i < sparks; i++) {
            const heading = 2 * Math.PI * (i + ((seed * (i + 1)) % 1) * 0.6) / sparks;
            const reach = 8 + 30 * age * (0.7 + ((seed * (i + 7)) % 1) * 0.6);
            const x = at.x + reach * Math.cos(heading);
            const y = at.y + reach * Math.sin(heading);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + 4 * Math.cos(heading), y + 4 * Math.sin(heading));
            ctx.stroke();
          }
        }
        // Flash: a white disc for the first 0.2 s.
        if (HIT_EFFECTS.flash && ms < 200) {
          ctx.shadowBlur = 16;
          ctx.fillStyle = 'rgb(255, 255, 240)';
          ctx.globalAlpha = 1 - ms / 200;
          ctx.beginPath();
          ctx.arc(at.x, at.y, 9, 0, 2 * Math.PI);
          ctx.fill();
          ctx.fillStyle = `rgb(${color})`;
        }
        // Target blink: the struck place flashes a bracket on and off for a second.
        if (HIT_EFFECTS.blink && ms < 1_000 && Math.floor(ms / 125) % 2 === 0) {
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(at.x - 11, at.y - 11, 22, 22);
        }
      }
      ctx.restore();
    },
  };
}
