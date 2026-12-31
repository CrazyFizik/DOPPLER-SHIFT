// Neutral traffic on the same state machines as the captain (stateMachine/machine.ts). Their
// transitions are guards: traders keep to their schedule. Legs are flown burn, coast, burn
// (cruise.ts), so a trader is a plume only at each end of a leg.
import { DecisionClock, SIM_DT } from '../clock';
import { DefenceSearch } from './DefenceSearch';
import { createRng } from '../rng';
import type { Controller, Order, SpaceShip } from '../ship/spaceShip';
import type { Vec2 } from '../vec';
import { Cruise, CRUISE_TUNING } from './cruise';
import { StateMachine, type State } from './stateMachine/machine';

/** Traders decide this often, s. */
const DECIDE_S = 5;

interface Step {
  ship: SpaceShip;
  time: number;
  orders: Order[];
}

/** The ship has braked onto `point` (within `radius`) at the end of a goTo. */
function arrivedAt(ship: SpaceShip, point: Vec2, radius: number): boolean {
  const s = ship.helm.s;
  return ship.helm.orderKind === 'goTo' && ship.helm.flight.pilot.arrived && Math.hypot(s.pos.x - point.x, s.pos.y - point.y) < radius;
}

/** A ferry stays this long at each port, drive off, s. */
export const FERRY_DWELL_S = 1_200;
/** A ferry is at a port within this distance, km. */
const FERRY_BERTH_KM = 20;

/**
 * A local ferry between ports: travel → dwell → travel. It flies to the next port, then a quiet
 * stay at the port with the drive off, so it is not a permanent plume next to the anchorage.
 */
export class FerryService implements Controller {
  private next = 1;
  private readonly decisions = new DecisionClock(DECIDE_S);
  private dwellUntil = -1;
  private readonly cruise = new Cruise();
  private readonly defenceSearch = new DefenceSearch();
  private readonly machine: StateMachine<Step>;

  constructor(private readonly ports: readonly Vec2[]) {
    const states: Record<string, State<Step>> = {
      travel: {
        next: (c) => [{ to: 'dwell', weight: arrivedAt(c.ship, this.ports[this.next], FERRY_BERTH_KM) ? 1 : 0 }],
        act: (c) => c.orders.push(...this.cruise.to(c.ship, this.ports[this.next], CRUISE_TUNING.trade_kms)),
      },
      dwell: {
        enter: (c) => {
          this.next = (this.next + 1) % this.ports.length;
          this.dwellUntil = c.time + FERRY_DWELL_S;
          this.cruise.reset();
        },
        next: (c) => [{ to: 'travel', weight: c.time >= this.dwellUntil ? 1 : 0 }],
        act: (c) => {
          if (c.ship.helm.orderKind !== 'coast') c.orders.push({ kind: 'coast' });
        },
      },
    };
    // Guards only: the stream is never drawn from for a choice of one.
    this.machine = new StateMachine(states, 'travel', createRng(1));
  }

  orders(ship: SpaceShip, dt = SIM_DT): Order[] {
    const orders = this.defenceSearch.Review(ship, []);
    const time = this.decisions.advance(dt);
    if (time === undefined) return orders;
    const step: Step = { ship, time, orders };
    this.machine.step(step);
    return step.orders;
  }
}

/** A trader shuttling along a lane: outbound ⇄ inbound, turning at each end. */
export class LaneTraffic implements Controller {
  private readonly cruise = new Cruise();
  private readonly defenceSearch = new DefenceSearch();
  private readonly decisions = new DecisionClock(DECIDE_S);
  private readonly machine: StateMachine<Step>;

  /** `arrival_km`: how close to a lane end counts as there. */
  constructor(private readonly ends: readonly [Vec2, Vec2], arrival_km: number, random: () => number, speed_kms: number = CRUISE_TUNING.trade_kms) {
    const leg = (goal: Vec2, back: string): State<Step> => ({
      enter: () => this.cruise.reset(),
      next: (c) => [{ to: back, weight: arrivedAt(c.ship, goal, arrival_km) ? 1 : 0 }],
      act: (c) => c.orders.push(...this.cruise.to(c.ship, goal, speed_kms)),
    });
    this.machine = new StateMachine({ outbound: leg(this.ends[1], 'inbound'), inbound: leg(this.ends[0], 'outbound') }, 'outbound', random);
  }

  orders(ship: SpaceShip, dt = SIM_DT): Order[] {
    const orders = this.defenceSearch.Review(ship, []);
    if (this.decisions.advance(dt) === undefined) return orders;
    const step: Step = { ship, time: 0, orders };
    this.machine.step(step);
    return step.orders;
  }
}
