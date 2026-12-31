import '../../fixtures/coldShips';
import { direction } from '../../fixtures/guidance';
import { encounterTime } from '../../../src/sim/ship/encounter';
import { Torpedo } from '../../../src/sim/weapons/torpedo/Torpedo';
import { eTubeSize } from '../../../src/sim/ship/enums';
import { duel, placedRound } from '../../fixtures/weapons';
import { expect, test } from 'vitest';
import { SIM_DT } from '../../../src/sim/clock';
import { type Order } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';
import { WEAPON_TUNING } from '../../../src/sim/weapons/tuning';
import { irPickupRange } from '../../../src/sim/weapons/physics/seekerSignals';
import { TORPEDOES } from '../../../src/sim/weapons/catalog/TorpedoCatalogue';
import { combatFeedback } from '../../../src/game/combatFeedback';
import { eObjectKind } from '../../../src/sim/sensors/enums';
import { ePastEstimate, eGuidanceMode } from '../../../src/sim/weapons/enums';



/** The log without the contact picture's call-outs: these tests follow the rounds alone. */
const weaponFeedback = (encounter: Parameters<typeof combatFeedback>[0], shipId: number) =>
  combatFeedback(encounter, shipId).filter((event) => event.kind !== 'contact');

test('an anti-radiation round falls back to infrared, chases a fleeing burning ship and hits', () => {
  const { player, raider, encounter, step } = duel();
  raider.Pds.Issue(0);
  // The raider runs down the line of sight with its drive lit and its radar off.
  let ordered = false;
  raider.AssignController({ orders: () => (ordered ? [] : (ordered = true, [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }])) });
  step(30);
  expect(raider.helm.thrust).toBeGreaterThan(0);
  const at = raider.helm.s.pos;
  encounter.AddRounds(Torpedo.Restore({
    id: encounter.AllocateRoundId(), ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', size: eTubeSize.Standard, mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: direction(0, encounterTime(encounter)),
    launched: encounterTime(encounter),
  }));
  const laws = new Set<string>();
  let homed = false;
  for (let s = 0; s < 2_000 && encounter.torpedoes.length > 0; s++) {
    step(1);
    for (const view of shipView(player, null, encounterTime(encounter), encounter.environment).torpedoes) laws.add(`${view.mode}:${view.law}`);
    homed ||= encounter.torpedoes.some((torpedo) => torpedo.homing === raider.id);
  }
  expect(homed).toBe(true);
  expect(laws).toContain('infrared:pureProportional');
  // One hit; a burst from astern on the drive may blow its reactor too (a flash in our log).
  const kinds = weaponFeedback(encounter, player.id).map((event) => event.kind);
  expect(kinds.filter((kind) => kind === 'hit')).toHaveLength(1);
  expect(kinds.every((kind) => kind === 'hit' || kind === 'blast')).toBe(true);
  expect(raider.Hull).toBeLessThan(WEAPON_TUNING.hull.points);
});

test('a flare dropped by a target that cuts its drive takes an infrared seeker; the fuse bursts at the decoy', () => {
  const { player, raider, encounter, step } = duel();
  raider.Pds.Issue(0);
  // As in the tail chase above: the raider runs away burning, an ARM falls back to infrared.
  let orders: Order[] = [{ kind: 'goTo', point: { x: 200_000, y: 1_000 } }];
  raider.AssignController({ orders: () => orders.splice(0) });
  step(30);
  const at = raider.helm.s.pos;
  encounter.AddRounds(Torpedo.Restore({
    id: encounter.AllocateRoundId(), ownerId: player.id, launchNumber: 1, trackNumber: 1, type: 'arm', size: eTubeSize.Standard, mode: eGuidanceMode.AntiRadiation,
    closest: null, pos: { x: at.x - 1_500, y: at.y }, vel: { x: 4, y: 0 }, launchVelocity: { x: 0, y: 0 }, deltaVLeft: TORPEDOES.arm.motor.deltaV_kms,
    homing: null, seekerOn: true, burning: false, aim: direction(0, encounterTime(encounter)),
    launched: encounterTime(encounter),
  }));
  const round = encounter.torpedoes.at(-1)!;
  const range = () => Math.hypot(round.pos.x - raider.helm.s.pos.x, round.pos.y - raider.helm.s.pos.y);
  for (let s = 0; s < 2_000 && range() > 150; s++) step(1);
  expect(round.homing).toBe(raider.id);
  // The raider starts a pack and cuts its drive. Each flare is cooler than a full plume
  // (SensorTuning.flare), so it only wins against a dark drive.
  orders = [{ kind: 'chaff' }, { kind: 'coast' }];
  step(raider.blueprint.cmee.interval_s);
  const flare = encounter.environment.objects.find((object) => object.kind === eObjectKind.Flare)!;
  expect(flare).toBeDefined();
  let decoyed = false;
  let lastPos = { ...round.pos };
  // Tick by tick near the flare, to find where the round burst.
  for (let k = 0; k < 600 / SIM_DT && encounter.torpedoes.includes(round); k++) {
    lastPos = { ...round.pos };
    step(SIM_DT);
    decoyed ||= encounter.environment.objects.some(o => o.kind === eObjectKind.Flare && o.id === round.homing);
  }
  expect(decoyed).toBe(true);
  expect(encounter.torpedoes).not.toContain(round);
  // A fuse burst, not a disarm, within the proximity distance (plus one tick's run) of the
  // nearest body. The pack has barely started to spread, so the flares, chaff and raider
  // sit within a couple of km: whichever enters the proximity distance first sets the fuse off.
  expect(encounter.disarmed).toEqual([]);
  const bodies = [...encounter.environment.objects.map((o) => o.pos), raider.helm.s.pos];
  const nearestBody = Math.min(...bodies.map((p) => Math.hypot(lastPos.x - p.x, lastPos.y - p.y)));
  const tickRun = Math.hypot(round.vel.x, round.vel.y) * SIM_DT + 1;
  expect(nearestBody).toBeLessThan(TORPEDOES.arm.fuse.proximity_km + tickRun);
  expect(Math.hypot(lastPos.x - flare.pos.x, lastPos.y - flare.pos.y)).toBeLessThan(10);
});

test('a lost direction has no pass, reversal or miss under either point policy', () => {
  const guidanceTuning = WEAPON_TUNING.guidance as { pastEstimate: ePastEstimate };
  const saved = guidanceTuning.pastEstimate;
  try {
    for (const behaviour of [ePastEstimate.Seek, ePastEstimate.Coast] as const) {
      guidanceTuning.pastEstimate = behaviour;
      const { player, encounter, step } = duel();
      const round = placedRound(encounter, player.id, { x: -50_000, y: -50_000 }, TORPEDOES.sarh.motor.deltaV_kms, {
        held: true, seekerOn: true, mode: eGuidanceMode.Active, vel: { x: 5, y: 0 },
        aim: direction(0, encounterTime(encounter)),
      });
      const fuel = round.deltaVLeft;
      step(400);
      expect(encounter.torpedoes, behaviour).toContain(round);
      expect(round.passed).toBe(false);
      expect(round.pos.x).toBeCloseTo(-48_000, 6);
      expect(round.pos.y).toBe(-50_000);
      expect(round.vel).toEqual({ x: 5, y: 0 });
      expect(round.deltaVLeft).toBe(fuel);
      expect(weaponFeedback(encounter, player.id)).toHaveLength(0);
    }
  } finally {
    guidanceTuning.pastEstimate = saved;
  }
});

test('an infrared seeker picks a plume up as far as its brightness allows: the range grows with its square root', () => {
  // Full Kestrel plume: the rated range; a quarter of it: half the range; a coasting drive: nothing.
  const receiver = TORPEDOES.arm.seeker.infrared!;
  expect(irPickupRange(receiver, 1)).toBe(receiver.range_km);
  expect(irPickupRange(receiver, 0.25)).toBeCloseTo(receiver.range_km / 2, 9);
  expect(irPickupRange(receiver, 0)).toBe(0);
  // SARH has no infrared seeker and cannot see the plume.
  expect(TORPEDOES.sarh.seeker.infrared).toBeUndefined();
  expect(irPickupRange(TORPEDOES.sarh.seeker.infrared, 1)).toBe(0);
});

test('infrared range follows the fitted receiver independently of the stock model', () => {
  const receiver = { range_km: 160 };
  expect(irPickupRange(receiver, 0.25)).toBe(80);
  expect(irPickupRange({ range_km: 2 * receiver.range_km }, 0.25)).toBe(160);
});
