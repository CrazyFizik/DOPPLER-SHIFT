import { eRoundEnd } from '../weapons/enums';
import { cloneRng } from '../rng';
import { retireRoundStream, streamFor } from './streams';
import type { Controller } from '../ship/spaceShip';
import { SIM_DT, TICKS_PER_SECOND } from '../clock';
import { largeBodies, type Environment, type SpaceObject } from '../environment';
import type { IHullFile } from '../sensors/identity/ContactIdentity';
import type { ISignature } from '../sensors/signals/Signature';
import type { SpaceShip } from '../ship/spaceShip';
import { Torpedo } from '../weapons/torpedo/Torpedo';
import type { BridgeReports } from '../weapons/reports/combatReport';
import type { ResolvedDetonation } from './BurstResolver';
import { RoundReadout, type RoundTelemetry } from '../weapons/reports/RoundReadout';
import { stepSpace, takeSnapshot, sense } from './scene';
import { issueOrders, serviceShips, fly, stepCrew, stepCountdowns, communicate, type ReactorBlast } from './shipPhases';
import { release, updateRounds, defend, reportRadarWarnings } from './weaponPhases';

export interface PhysicalIntercept
{
    readonly id: number;
    readonly ownerId: number;
    /** Null for a round lost to another burst. Only PDS has a defending ship. */
    readonly defender: number | null;
    readonly time: number;
    readonly pos: Readonly<Pose['pos']>;
}

export const TORPEDO_IDS = 500_000;
type Pose = SpaceShip['helm']['s'];
type DamageHandler = (source: SpaceShip, target: SpaceShip, lost: boolean, time: number) => boolean;
type Countdown = { shipId: number; pieceId: number | null; at: number };

export interface IFlightInterval
{
    readonly ships: ReadonlyMap<number, Pose>;
    readonly objects: readonly SpaceObject[];
}

/** The encounter alone advances the clock and dispatches the phases of a battle. */
export class Encounter
{
    private static readonly BlastHistory = 32;
    private static readonly RoundHistory = 64;
    private _library: readonly IHullFile[] | null = null;
    private readonly _seed: number;
    private readonly _environment: Environment;
    private readonly _streams = new Map<string, () => number>();
    private readonly _reportedLosses = new WeakSet<SpaceShip>();
    private readonly _usedIds = new Set<number>();
    private readonly _joined = new WeakSet<SpaceShip>();
    private readonly _byId = new Map<number, SpaceShip>();
    private _ships: readonly SpaceShip[] = [];
    private _tick = 0;
    private _timeTicks = 0;
    private _nextId = TORPEDO_IDS;
    private readonly _rounds: Torpedo[] = [];
    private _snapshot: readonly ISignature[] = [];
    private readonly _reports: BridgeReports = new Map();
    private readonly _disarmed: number[] = [];
    private readonly _intercepts: PhysicalIntercept[] = [];
    private readonly _detonations: ResolvedDetonation[] = [];
    private readonly _blasts: ReactorBlast[] = [];
    private readonly _countdowns: Countdown[] = [];
    private _damageHandler?: DamageHandler;
    private _stepping = false;
    private _reverseSensing = false;
    private _cruiseDistance_km?: number;

    public constructor(seed: number, ships: readonly SpaceShip[], environment: Environment)
    {
        this._seed = seed;
        this._environment = environment;
        for (const ship of ships) this.Join(ship);
    }

    /* eslint-disable @typescript-eslint/naming-convention -- Stable names on the existing scenario and bridge boundary. */
    public get seed(): number { return this._seed; }
    public get tick(): number { return this._tick; }
    public get timeTicks(): number { return this._timeTicks; }
    public get ships(): readonly SpaceShip[] { return this._ships; }
    public get environment(): Environment { return this._environment; }
    public get streams(): Map<string, () => number> { return this._streams; }
    public get torpedoes(): readonly Torpedo[] { return this._rounds; }
    public get snapshot(): readonly ISignature[] { return this._snapshot; }
    public get combatReports(): BridgeReports { return this._reports; }
    public get disarmed(): readonly number[] { return this._disarmed; }
    public get intercepts(): readonly PhysicalIntercept[] { return this._intercepts; }
    public get detonations(): readonly ResolvedDetonation[] { return this._detonations; }
    public get blasts(): readonly ReactorBlast[] { return this._blasts; }
    public get countdowns(): readonly Countdown[] { return this._countdowns; }
    public get cruiseDistance_km(): number | undefined { return this._cruiseDistance_km; }
    public set cruiseDistance_km(value: number | undefined) { this._cruiseDistance_km = value; }
    public get reverseSensing(): boolean { return this._reverseSensing; }
    public set reverseSensing(value: boolean) { this._reverseSensing = value; }
    public get onDamage(): DamageHandler | undefined { return this._damageHandler; }
    public set onDamage(handler: DamageHandler | undefined) { this._damageHandler = handler; }
    /* eslint-enable @typescript-eslint/naming-convention */

    public Join(ship: SpaceShip): void
    {
        if (this._byId.has(ship.id) || (this._usedIds.has(ship.id) && !this._joined.has(ship))) throw new Error('Duplicate ship ID ' + ship.id);
        this._library = null;
        this._joined.add(ship);
        this._usedIds.add(ship.id);
        this._byId.set(ship.id, ship);
        this._ships = Object.freeze([...this._ships, ship].sort((a, b) => a.id - b.id));
    }

    public Depart(id: number): void
    {
        const ship = this._byId.get(id);
        if (!ship) return;
        ship.PublishTelemetry([]);
        this._byId.delete(id);
        this._library = null;
        this._ships = Object.freeze(this._ships.filter(ship => ship.id !== id));
    }

    public get Library(): readonly IHullFile[] | null { return this._library; }
    public IndexHulls(files: IHullFile[]): void
    {
        // The identity model caches its library by reference. A roster change replaces the whole catalogue.
        for (const file of files)
        {
            for (const emitter of file.emitters)
            {
                Object.freeze(emitter.params);
                Object.freeze(emitter);
            }
            Object.freeze(file.emitters);
            Object.freeze(file.reply);
            Object.freeze(file);
        }
        this._library = Object.freeze(files);
    }

    public FindShip(id: number): SpaceShip | undefined { return this._byId.get(id); }

    /** Restore a scenario clock without taking a partial simulation step. */
    public RestoreClock(timeTicks: number, tick = this._tick): void
    {
        if (!Number.isFinite(timeTicks) || timeTicks < 0 || !Number.isInteger(tick) || tick < 0) throw new RangeError('Invalid encounter clock');
        this._timeTicks = timeTicks;
        this._tick = tick;
    }

    public AllocateRoundId(): number { return this._nextId++; }

    public AddRounds(...rounds: Torpedo[]): void
    {
        for (const round of rounds)
        {
            if (this._rounds.some(other => round.id === other.id)) throw new Error('Duplicate round ID ' + round.id);
            this._nextId = Math.max(this._nextId, round.id + 1);
            this._rounds.push(round);
        }
    }

    public RemoveRound(round: Torpedo): void
    {
        const index = this._rounds.indexOf(round);
        if (index < 0) return;
        this._rounds.splice(index, 1);
        if (round.Outcome) retireRoundStream(this, round.id);
    }

    public SetScene(scene: ISignature[]): void
    {
        for (const signature of scene)
        {
            Object.freeze(signature.pos);
            Object.freeze(signature.vel);
            Object.freeze(signature);
        }
        this._snapshot = Object.freeze(scene);
    }

    public BeginLoss(ship: SpaceShip): boolean
    {
        if (this._reportedLosses.has(ship)) return false;
        this._reportedLosses.add(ship);
        return true;
    }

    public ScheduleExplosion(countdown: Countdown): void { this._countdowns.push(countdown); }

    public DueExplosions(time: number): readonly Countdown[]
    {
        const due = this._countdowns.filter(c => c.at <= time);
        if (due.length) this._countdowns.splice(0, this._countdowns.length, ...this._countdowns.filter(c => c.at > time));
        return due;
    }

    public RecordBlast(event: ReactorBlast): void
    {
        this._blasts.push(event);
        if (this._blasts.length > Encounter.BlastHistory) this._blasts.shift();
    }

    /** A round can enter here only after its single terminal claim. Combine all roles before delivering to a bridge. */
    private DeliverFlash(event: PhysicalIntercept | ResolvedDetonation, weapon: number, poses?: ReadonlyMap<number, Pose>): void
    {
        let bodies: readonly SpaceObject[] | undefined;
        for (const observer of this._ships)
        {
            const owner = event.ownerId === observer.id;
            // A fragment casualty has no independent flash for bystanders. Its owner still gets the loss.
            if (!owner && 'defender' in event && event.defender === null) continue;
            const damaged = 'affected' in event && event.affected.includes(observer.id);
            const defended = 'defender' in event && event.defender === observer.id;
            let pos = event.pos;
            if (!owner && !damaged && !defended)
            {
                if (observer.Destroyed) continue;
                const own = poses?.get(observer.id)?.pos ?? observer.helm.s.pos;
                const estimate = observer.Cms.LocateFlash(own, pos, event.time, bodies ??= largeBodies(this._environment));
                if (!estimate) continue;
                pos = estimate;
            }
            observer.ReportFlash(event.time, {
                pos, damaged, defended,
                own: owner ? { weapon, result: 'affected' in event ? eRoundEnd.Burst : eRoundEnd.Intercepted } : null,
            });
        }
    }

    public RecordIntercept(event: PhysicalIntercept, weapon: number): void
    {
        this._intercepts.push(event);
        this.DeliverFlash(event, weapon);
        if (this._intercepts.length > Encounter.RoundHistory) this._intercepts.shift();
    }

    public RecordBurst(event: ResolvedDetonation, weapon: number, poses: ReadonlyMap<number, Pose>): void
    {
        this._detonations.push(event);
        this.DeliverFlash(event, weapon, poses);
        if (this._detonations.length > Encounter.RoundHistory) this._detonations.shift();
    }

    public RecordDisarm(id: number): void
    {
        this._disarmed.push(id);
        if (this._disarmed.length > Encounter.RoundHistory) this._disarmed.shift();
    }

    /** The scene is sampled once, before any new launch or impact. */
    public Step(dt: number): void
    {
        if (this._stepping) throw new Error('Encounter is already advancing');
        this._stepping = true;
        const next = this._timeTicks + dt * TICKS_PER_SECOND;
        const time = next * SIM_DT;
        stepCrew(this, time);
        stepCountdowns(this, time);
        serviceShips(this, time, dt);
        this.PublishTelemetry();
        issueOrders(this, dt);
        for (const ship of this._ships) ship.BeginWeaponStep();

        const interval = this.AdvanceFlight(time, dt);
        this.PublishTelemetry();
        const bodies = largeBodies(this._environment);
        takeSnapshot(this, time, bodies, dt);
        sense(this, next, time, dt, bodies);

        release(this, time);
        updateRounds(this, time, dt, interval, bodies);
        defend(this, time, dt);
        this.PublishTelemetry();
        reportRadarWarnings(this, time);
        communicate(this, time);
        stepCrew(this, time);
        this._tick++;
        this._timeTicks = next;
        this._stepping = false;
    }

    private AdvanceFlight(time: number, dt: number): IFlightInterval
    {
        const ships = new Map<number, Pose>();
        for (const ship of this._ships)
        {
            const pose = ship.helm.s;
            ships.set(ship.id, { ...pose, ...ship.CaptureMotion() });
        }
        fly(this, dt);
        const objects = stepSpace(this, time, dt);
        for (const round of this._rounds) round.AdvanceFlight(time, dt);
        return { ships, objects };
    }

    private PublishTelemetry(): void
    {
        if (this._rounds.length === 0)
        {
            for (const ship of this._ships) if (ship.OwnRounds.length) ship.PublishTelemetry([]);
            return;
        }
        const groups = new Map<number, RoundTelemetry[]>();
        for (const round of this._rounds)
        {
            const group = groups.get(round.ownerId);
            const telemetry = RoundReadout.Capture(round);
            if (group) group.push(telemetry);
            else groups.set(round.ownerId, [telemetry]);
        }
        for (const ship of this._ships) ship.PublishTelemetry(groups.get(ship.id) ?? []);
    }

    /** A battle continuation. Scenario callbacks belong to the caller and must never keep the parent alive. */
    public Clone(controller?: (source: SpaceShip) => Controller, onDamage?: DamageHandler): Encounter
    {
        if (this._stepping) throw new Error('Branch only after a completed step');
        if (this._damageHandler && (!onDamage || onDamage === this._damageHandler))
            throw new Error('Provide an independent damage callback for the branch');
        const { activity, ...environment } = this._environment;
        const copy = new Encounter(this._seed, [], structuredClone(environment));
        if (activity) copy._environment.activity = activity.Clone();
        for (const [key, draw] of this._streams) copy._streams.set(key, cloneRng(draw));
        for (const source of this._ships)
        {
            const captain = controller?.(source) ?? source.controller.Clone?.();
            if (!captain) throw new Error('Provide a branch controller for ship ' + source.id);
            const id = source.id;
            const ship = source.Clone(captain, purpose => streamFor(copy, id, purpose));
            copy.Join(ship);
            if (this._reportedLosses.has(source)) copy._reportedLosses.add(ship);
        }
        for (const id of this._usedIds) copy._usedIds.add(id);
        for (const round of this._rounds) copy.AddRounds(Torpedo.Restore(round.Snapshot()));
        copy._nextId = this._nextId;
        copy._library = this._library;
        copy.RestoreClock(this._timeTicks, this._tick);
        copy.SetScene(structuredClone([...this._snapshot]));
        for (const [id, reports] of this._reports) copy._reports.set(id, structuredClone(reports));
        copy._disarmed.push(...this._disarmed);
        copy._detonations.push(...this._detonations);
        copy._intercepts.push(...this._intercepts);
        copy._blasts.push(...this._blasts.map(blast => blast.Clone()));
        copy._countdowns.push(...structuredClone(this._countdowns));
        copy._reverseSensing = this._reverseSensing;
        copy._cruiseDistance_km = this._cruiseDistance_km;
        copy._damageHandler = onDamage;
        return copy;
    }
}
