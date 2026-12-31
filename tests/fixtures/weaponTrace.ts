import { Torpedo } from '../../src/sim/weapons/torpedo/Torpedo';
import { KESTREL_BLUEPRINT } from '../../src/sim/blueprints';
import { advanceClock, createClock, type SimulationRate, type Warp } from '../../src/sim/clock';
import { eStreamPurpose } from '../../src/sim/enums';
import { eTrackStatus } from '../../src/sim/sensors/enums';
import { createEncounter, stepEncounter, streamFor } from '../../src/sim/ship/encounter';
import { eSide, eTubeSize } from '../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm, type Order } from '../../src/sim/ship/spaceShip';

/** Read only the samples requested by the simulation. Stream order across observers is immaterial. */
export function traceEngagement(seed: number, rate: SimulationRate, warp: Warp, reverse: boolean) {
  const helm = new PlayerHelm();
  const ships = [1, 2, 3].map(id => {
    const s = createSpaceShip(id, { side: id === 1 ? eSide.Red : eSide.Blue, hullNumber: 10 + id,
      blueprint: KESTREL_BLUEPRINT }, id === 1 ? helm : new PlayerHelm());
    s.helm.s.pos = { x: id === 1 ? -60 : 0, y: id === 3 ? 20 : 0 };
    s.helm.s.vel = { x: 0, y: 0 };
    return s;
  });
  const [gun] = ships;
  gun.Bay.Issue({ cmd: 3 });
  const world = createEncounter(seed, ships);
  world.reverseSensing = reverse;
  const draws: Record<string, number[]> = {};
  for (const ship of ships) for (const purpose of Object.values(eStreamPurpose)) {
    const key = ship.id + ':' + purpose;
    const draw = streamFor(world, ship.id, purpose);
    world.streams.set(key, () => {
      const value = draw();
      (draws[key] ??= []).push(value);
      return value;
    });
  }

  // A separate armed pass with no propulsion or data link tests swept event time and damage.
  if (seed === 29) {
    ships[1].Pds.Issue(0);
    ships[2].Pds.Issue(0);
    world.AddRounds(Torpedo.Restore({
      id: world.AllocateRoundId(), ownerId: 1, launchNumber: 99, trackNumber: 99, type: 'cmd',
      size: eTubeSize.Standard, mode: null, closest: null, pos: { x: -25, y: 0 }, vel: { x: 6, y: 0 },
      launchVelocity: { x: 0, y: 0 }, deltaVLeft: 0, homing: null, seekerOn: true, burning: false,
      aim: { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, time: 0 }, launched: 0, armed: true,
    }));
  }

  let requested = false;
  function sample() {
    const orders: Order[] = [];
    if (world.tick === 0) orders.push({ kind: 'radarRange', km: 500 }, { kind: 'radar', on: true }, { kind: 'mti', on: false });
    const row = gun.sensors.contacts.Records.find(c => c.status === eTrackStatus.Confirmed && c.pos &&
      Math.abs(c.pos.x) < 6 && Math.hypot(c.pos.x, c.pos.y) <= Math.max(8, 2 * c.uncertainty + 1));
    if (!requested && row) {
      orders.push({ kind: 'launch', track: row.number, reference: row.reference, tube: 0 });
      requested = true;
    }
    for (const order of orders) helm.push(order);
    for (const key of Object.keys(draws)) delete draws[key];
    stepEncounter(world, 1 / rate);
    return structuredClone({
      tick: world.timeTicks,
      orders,
      sense: ships.map(s => ({
        id: s.id, lock: s.units.avionics.fireControl.LockedTrack, solution: s.units.avionics.fireControl.HasSolution,
        tracks: s.sensors.contacts.Records.map(c => ({ number: c.number, ref: c.reference, status: c.status,
          range: c.lastRange, bearing: c.lastBearing, fix: c.lastUpdate, pos: c.pos, vel: c.vel, error: c.uncertainty })),
      })),
      release: ships.map(s => ({ serial: s.Wcs.TotalLaunches, aboard: s.Bay.Total,
        tubes: s.Bay.Tubes, stores: s.Bay.Stores, salvo: s.Wcs.Salvo })),
      round: world.torpedoes.map(r => ({ id: r.id, owner: r.ownerId, track: r.trackNumber, type: r.type, mode: r.mode,
        motor: r.deltaVLeft, pos: r.pos, vel: r.vel, aim: r.aim, homing: r.homing, armed: r.armed })),
      // Keep the reference schema stable. Recipient IDs are checked separately from the reference trace.
      burst: world.detonations.map(({ id, ownerId, homing, pos, time }) => ({ id, ownerId, homing, pos, time })),
      defence: ships.map(s => s.Pds.State),
      end: ships.map(s => ({ id: s.id, hull: s.Hull, pos: s.helm.s.pos, vel: s.helm.s.vel,
        reports: world.combatReports.get(s.id) ?? [] })),
      draws: Object.fromEntries(Object.keys(draws).sort().map(key => [key, draws[key]])),
    });
  }
  const samples: ReturnType<typeof sample>[] = [];
  const clock = createClock();
  clock.warp = warp;
  for (let frame = 0; frame < 4 * 60 / warp; frame++) {
    const steps = advanceClock(clock, 1 / 60, false, rate);
    for (let i = 0; i < steps; i++) samples.push(sample());
  }
  return samples;
}
