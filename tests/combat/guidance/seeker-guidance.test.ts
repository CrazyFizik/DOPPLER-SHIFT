import { duel, placedRound } from '../../fixtures/weapons';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { type Order, stockPds } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { irPickupRange, TORPEDOES } from '../../../src/sim/weapons/torpedoBlueprints';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { guidance, guidanceLaw, type Torpedo } from '../../../src/sim/weapons/torpedo';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { ePastEstimate, eGuidanceMode } from '../../../src/sim/weapons/enums';



/** The log without the contact picture's call-outs: these tests follow the rounds alone. */
const weaponFeedback = (encounter: Parameters<typeof combatFeedback>[0], shipId: number) =>
  combatFeedback(encounter, shipId).filter((event) => event.kind !== 'contact');

test('an infrared seeker leads a crossing target by proportional navigation; pure pursuit would lag it', () => {
  const round = (mode: eGuidanceMode.Infrared | eGuidanceMode.Active): Torpedo => ({
    id: 1, ownerId: 1, launchNumber: 1, trackNumber: 1, type: 'fast', mode, closest: null,
    pos: { x: 0, y: 0 }, vel: { x: 3, y: 1 }, deltaVLeft: TORPEDOES.fast.motor.deltaV_kms, homing: 2, seekerOn: true,
    burning: false, aim: { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 }, time: 0 }, launched: 0,
  });
  // The target crosses the line of sight to +y, the torpedo drifts across it to +y too.
  const target = { pos: { x: 1_000, y: 0 }, vel: { x: 0, y: 5 } };
  const infrared = round(eGuidanceMode.Infrared);
  expect(guidanceLaw(infrared)).toBe('proportional');
  expect(guidance(infrared, target, true).y).toBeGreaterThan(0);
  // Pure pursuit ignores the target's motion and damps its own drift: it steers to -y.
  const pursuit = { ...infrared };
  const laws = WEAPON_TUNING.guidance.laws as Record<string, string>;
  laws.infrared = 'pursuit';
  try {
    expect(guidanceLaw(pursuit)).toBe('pursuit');
    expect(guidance(pursuit, target, true).y).toBeLessThan(0);
  } finally {
    laws.infrared = 'proportional';
  }
  // Proportional navigation leads the crossing target: it steers to +y.
  const proportional = round(eGuidanceMode.Active);
  expect(guidanceLaw(proportional)).toBe('proportional');
  expect(guidance(proportional, target, true).y).toBeGreaterThan(0);
  // The midcourse always flies proportional navigation.
  expect(guidanceLaw({ ...pursuit, seekerOn: false })).toBe('proportional');
});

test('an anti-radiation round falls back to infrared, chases a fleeing burning ship and hits', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  // The raider runs away down the torpedo's line with its drive lit; its radar is off. Pure
  // pursuit wins a tail chase; a crossing target outruns its lag.
  let ordered = false;
  raider.controller = { orders: () => (ordered ? [] : (ordered = true, [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }])) };
  step(30);
  expect(raider.helm.thrust).toBeGreaterThan(0);
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT },
    launched: encounter.tick * SIM_DT,
  });
  const laws = new Set<string>();
  let homed = false;
  for (let s = 0; s < 2_000 && encounter.torpedoes.length > 0; s++) {
    step(1);
    for (const view of shipView(player, null, encounter.tick * SIM_DT, encounter.environment, encounter.torpedoes).torpedoes) laws.add(`${view.mode}:${view.law}`);
    homed ||= encounter.torpedoes.some((torpedo) => torpedo.homing === raider.id);
  }
  expect(homed).toBe(true);
  expect(laws).toContain('infrared:proportional');
  // One hit; a burst from astern on the drive may blow its reactor too (a flash in our log).
  const kinds = weaponFeedback(encounter, player.id).map((event) => event.kind);
  expect(kinds.filter((kind) => kind === 'hit')).toHaveLength(1);
  expect(kinds.every((kind) => kind === 'hit' || kind === 'blast')).toBe(true);
  expect(raider.weapons.hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('a flare dropped by a target that cuts its drive takes an infrared seeker; the fuse bursts at the decoy', () => {
  const { player, raider, encounter, step } = duel();
  stockPds(raider, 0);
  // As in the tail chase above: the raider runs away burning, an ARM falls back to infrared.
  let orders: Order[] = [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }];
  raider.controller = { orders: () => orders.splice(0) };
  step(30);
  const at = raider.helm.s.pos;
  encounter.torpedoes.push({
    id: encounter.nextTorpedoId++, ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: { pos: { ...at }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT },
    launched: encounter.tick * SIM_DT,
  });
  const round = encounter.torpedoes.at(-1)!;
  const range = () => Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 2_000 && range() > 150; s++) step(1);
  expect(round.homing).toBe(raider.id);
  // Close in, the raider drops a decoy kit (chaff and a flare) and cuts its drive: a flare is
  // cooler than a full plume (SENSOR_TUNING.flare), so it only wins against a dark drive.
  orders = [{ kind: 'chaff' }, { kind: 'coast' }];
  step(1);
  const flare = encounter.environment.objects.find((object) => object.kind === eObjectKind.Flare)!;
  expect(flare).toBeDefined();
  let decoyed = false;
  let lastPos = { ...round.pos };
  // Tick by tick near the flare, to find where the round burst.
  for (let k = 0; k < 600 / SIM_DT && encounter.torpedoes.includes(round); k++) {
    lastPos = { ...round.pos };
    step(SIM_DT);
    decoyed ||= round.homing === flare.id;
  }
  expect(decoyed).toBe(true);
  expect(encounter.torpedoes).not.toContain(round);
  // A fuse burst, not a disarm, within the proximity distance (plus one tick's run) of the
  // nearest body. The flare leaves the ship at 0.05 km/s, so the flare, the chaff and the raider
  // sit within a couple of km: whichever enters the proximity distance first sets the fuse off.
  expect(encounter.disarmed).toEqual([]);
  const bodies = [...encounter.environment.objects.map((o) => o.pos), raider.helm.s.pos];
  const nearestBody = Math.min(...bodies.map((p) => Math.hypot(lastPos.x - p.x, lastPos.y - p.y)));
  const tickRun = Math.hypot(round.vel.x, round.vel.y) * SIM_DT + 1;
  expect(nearestBody).toBeLessThan(TORPEDOES.arm.fuse.proximity_km + tickRun);
  expect(Math.hypot(lastPos.x - flare.pos.x, lastPos.y - flare.pos.y)).toBeLessThan(10);
});

test('past its estimate with nothing in its seeker, a round seeks back or coasts on, as set; it is no miss', () => {
  const guidanceTuning = WEAPON_TUNING.guidance as { pastEstimate: ePastEstimate };
  const saved = guidanceTuning.pastEstimate;
  try {
    for (const behaviour of [ePastEstimate.Seek, ePastEstimate.Coast] as const) {
      guidanceTuning.pastEstimate = behaviour;
      const { player, encounter, step } = duel();
      // Far from every ship, seeker open, running at an empty estimate 500 km ahead.
      const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.fast.motor.deltaV_kms, true);
      Object.assign(round, { seekerOn: true, mode: 'active', vel: { x: 5, y: 0 } });
      round.aim = { pos: { x: -49_500, y: -50_000 }, vel: { x: 0, y: 0 }, time: encounter.tick * SIM_DT };
      for (let s = 0; s < 400 && !round.passed; s++) step(1);
      expect(round.passed, behaviour).toBe(true);
      const at = { vel: { ...round.vel }, deltaV: round.deltaVLeft };
      step(120);
      expect(encounter.torpedoes, behaviour).toContain(round);
      if (behaviour === ePastEstimate.Coast) {
        // Straight on: no thrust, no Δv spent.
        expect(round.vel).toEqual(at.vel);
        expect(round.deltaVLeft).toBe(at.deltaV);
      } else {
        // Back toward the estimate: it brakes its run away from it.
        expect(round.vel.x).toBeLessThan(at.vel.x);
        expect(round.deltaVLeft).toBeLessThan(at.deltaV);
      }
      expect(weaponFeedback(encounter, player.id)).toHaveLength(0);
    }
  } finally {
    guidanceTuning.pastEstimate = saved;
  }
});

test('an infrared seeker picks a plume up as far as its brightness allows: the range grows with its square root', () => {
  // Full Kestrel plume: the rated range; a quarter of it: half the range; a coasting drive: nothing.
  expect(irPickupRange('arm', 1)).toBe(TORPEDOES.arm.seeker.infrared!.range_km);
  expect(irPickupRange('arm', 0.25)).toBeCloseTo(TORPEDOES.arm.seeker.infrared!.range_km / 2, 9);
  expect(irPickupRange('arm', 0)).toBe(0);
  // FAST has no infrared seeker (owner, 06.12): it sees no plume at all.
  expect(TORPEDOES.fast.seeker.infrared).toBeUndefined();
  expect(irPickupRange('fast', 1)).toBe(0);
});
