import { cloneRng } from '../../rng';
// A probabilistic finite-state machine (a Markov decision chain with guards).
//
// Each state lists its outgoing choices for the current context, each with a weight; staying is
// a choice like any other (a choice whose `to` is the state itself). One roulette spin picks the
// next state. A guard is a weight of 0 or 1: a state whose only positive choice is one transition
// takes it for sure. A choice may carry data (which track, which weapon) that the new state
// receives on entry. With no positive weight the machine stays where it is.
//
// The machine owns no behaviour: states are plain objects, so each AI keeps its logic in its own
// states and nothing is inherited.
import { roulette } from './roulette';

export interface Choice {
  to: string;
  weight: number;
  data?: unknown;
}

export interface State<C> {
  /** Runs when the machine enters this state (also on the first step), with the choice's data. */
  enter?(context: C, data: unknown): void;
  /** Runs on every step the machine is in this state, after any transition. */
  act?(context: C): void;
  /** The weighted choices out of this state now. */
  next?(context: C): readonly Choice[];
}

export class StateMachine<C> {
  private name: string;
  private started = false;

  constructor(private readonly states: Readonly<Record<string, State<C>>>, initial: string, private readonly random: () => number) {
    if (!states[initial]) throw new Error(`Unknown state ${initial}`);
    this.name = initial;
  }

  /** A captain supplies its own decision closures. Several machines can share one continued stream. */
  Clone(states: Readonly<Record<string, State<C>>>, random = cloneRng(this.random)): StateMachine<C> {
    const copy = new StateMachine(states, this.name, random);
    copy.started = this.started;
    return copy;
  }

  get state(): string {
    return this.name;
  }

  /** Choose the next state by roulette, enter it if it changed, then act in it. */
  step(context: C): string {
    if (!this.started) {
      this.started = true;
      this.states[this.name].enter?.(context, undefined);
    }
    const choice = roulette((this.states[this.name].next?.(context) ?? []).map((value) => ({ value, weight: value.weight })), this.random);
    if (choice && choice.to !== this.name) {
      const target = this.states[choice.to];
      if (!target) throw new Error(`Unknown state ${choice.to}`);
      this.name = choice.to;
      target.enter?.(context, choice.data);
    } else if (choice?.data !== undefined) {
      // A self-transition with data re-enters the state (a fresh decision in the same state).
      this.states[this.name].enter?.(context, choice.data);
    }
    this.states[this.name].act?.(context);
    return this.name;
  }
}
