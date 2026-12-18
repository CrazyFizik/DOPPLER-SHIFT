import { SIM_DT } from '../sim/clock';
import { sameGoal, ZERO } from '../sim/flight/flightPilot';
import { applyOrder, type SpaceShip } from '../sim/ship/spaceShip';
import { length, sub, type Vec2 } from '../sim/vec';
import { eTugPhase } from './enums';
import { CeresYard } from './ceres/CeresYard';
import type { Base } from './sectorMap';

const Service = {
    Alongside_km: 0.5,
    RelativeSpeed_kms: 0.001,
} as const;

/** The emergency auxiliary flies a reported motion fix with the installed two-burn pilot. */
export class RescueFlight
{
    private _phase = eTugPhase.Inbound;
    private _repairUntil_s = 0;

    public get Phase(): eTugPhase { return this._phase; }
    public get RepairUntil_s(): number { return this._repairUntil_s; }

    public constructor(public readonly Ship: SpaceShip, private readonly _home: Base)
    {
        Ship.helm.s.pos = { ..._home.pos };
        Ship.helm.s.vel = { ...(_home.velocity ?? ZERO) };
    }

    public Alongside(pos: Vec2, vel: Vec2): boolean
    {
        const own = this.Ship.helm.s;
        return length(sub(own.pos, pos)) <= Service.Alongside_km
            && length(sub(own.vel, vel)) <= Service.RelativeSpeed_kms;
    }

    /** An updated fix changes the course only when the caller has manoeuvred. */
    public Fix(pos: Vec2, vel: Vec2): void
    {
        const helm = this.Ship.helm;
        const last = helm.rendezvous;
        if (last && sameGoal(last, { pos, vel }, (helm.timeTicks - last.timeTicks) * SIM_DT)) return;
        applyOrder(this.Ship, { kind: 'rendezvous', point: pos, velocity: vel });
    }

    /** Forecast the first burn immediately. Once under way, follow the pilot's own deadline. */
    public Eta(now: number): number
    {
        const helm = this.Ship.helm;
        const fix = helm.rendezvous;
        if (!fix) return Infinity;
        const pilot = helm.flight.pilot;
        if (fix.timeTicks !== helm.timeTicks)
            return pilot.ticksLeft > 0 ? now + pilot.ticksLeft * helm.dt : Infinity;
        const estimate = helm.flight.estimate(helm.s, fix, helm.dt);
        return Number.isFinite(estimate.deltaV) ? now + estimate.ticks * helm.dt : Infinity;
    }

    public BeginRepairs(until_s: number): void
    {
        this._phase = eTugPhase.Alongside;
        this._repairUntil_s = until_s;
    }

    /** The director calls once per second. Only time alongside counts towards the repair. */
    public RepairComplete(now: number, pos: Vec2, vel: Vec2): boolean
    {
        this.Fix(pos, vel);
        if (this.Alongside(pos, vel)) return now >= this._repairUntil_s;
        this._repairUntil_s++;
        return false;
    }

    /** Hold the moving fix through both burns. Repeatedly restarting the turn prevents acceleration. */
    public ReturnToPort(): boolean
    {
        if (CeresYard.Alongside(this.Ship, this._home)) return true;
        const helm = this.Ship.helm;
        if (this._phase !== eTugPhase.Returning || !helm.rendezvous || helm.flight.pilot.arrived)
        {
            this._phase = eTugPhase.Returning;
            this.Fix(this._home.pos, this._home.velocity ?? ZERO);
        }
        return false;
    }
}
