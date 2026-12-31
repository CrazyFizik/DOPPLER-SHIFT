import { WeaponSignals, type IWeaponFlash, type WeaponSignal } from '../../weapons/reports/WeaponSignals';
import type { DefenceAttempt, PointDefence } from '../../weapons/defence/PointDefence';
import type { eStreamPurpose } from '../../enums';
import type { ISectionIntegrity, IVessel, VesselMotion } from '../../IVessel';
import type { CountermeasureEjectionEquipment } from '../../weapons/defence/CountermeasureEjectionEquipment';
import { WeaponControlSystem, type WeaponControlView } from '../../weapons/control/WeaponControlSystem';
import type { GuidanceUpdate, LaunchRecord, RoundRequest } from '../../weapons/guidance/GuidanceMessages';
import type { TacticalPicture } from '../../sensors/picture/TacticalPicture';
import type { Cms } from '../../sensors/units/Cms';
import type { MissionBay } from '../../weapons/bay/MissionBay';
import type { TorpedoType } from '../../weapons/catalog/TorpedoBlueprint';
import { type ShipBlueprint, massBudget } from '../../blueprints';
import { TICKS_PER_SECOND } from '../../clock';
import { DistressBeacon } from '../../comms/DistressBeacon';
import { Transponder } from '../../comms/Transponder';
import { BandPlan } from '../../comms/BandPlan';
import { Emission, type IFingerprint } from '../../sensors/signals/Emission';
import { eAssessment, eEmitterKind, eTrackStatus } from '../../sensors/enums';
import type { IRwr } from '../../sensors/units/EsmReceiver';
import type { ContactRecord } from '../../sensors/picture/ContactRecord';
import type { IRadarState } from '../../sensors/units/RadarControls';
import type { IContactPicture } from '../../sensors/picture/IContactPicture';
import type { ISenseContext } from '../../sensors/units/ISenseContext';
import type { IEchoTransfer } from '../../sensors/units/Cms';
import type { RoundTelemetry } from '../../weapons/reports/RoundReadout';
import { WEAPON_TUNING } from '../../weapons/tuning';
import { orderSpeedLimit } from '../../flight/speedLimit';
import { clampLength } from '../../flight/flightPilot';
import { designAcceleration } from '../../blueprints';
import { eCrewStatus, ePowerState, eRepairDifficulty, eShipLoss } from '../enums';
import { type ShipIdentity, rankOf, pennantOf } from '../registry';
import { copyUnits, unitsFromBlueprint, type ShipUnits } from '../units';
import { cloneHelm, addRoutePoint, orderCoast, orderCourse, orderRendezvous, orderStation, goToPoint, orderStop, toggleKeepCourse, type FlightState } from '../flightState';
import { applyShipDamage, applyUnitConsequences, type HitResult } from '../damage';
import type { Vec2 } from '../../vec';
import type { UnitChange } from '../subsystem';
import type { Controller, Order, ShipEw, ShipRegistration } from '../spaceShip';
import { radarEffectiveness, fireControlEffectiveness, fireControlTrack, ewEffectiveness, ewSuite } from '../shipChannels';

type ShipEmitter = Exclude<eEmitterKind, eEmitterKind.Seeker | eEmitterKind.Equipment>;

interface Crew
{
    readonly status: eCrewStatus;
    readonly evacuationAt: number | null;
    readonly resolvedAt: number | null;
}

export interface ShipStatus
{
    readonly hull: number;
    readonly sections: Readonly<ShipUnits['hull']['structure']['sections']>;
    readonly destroyed: boolean;
    readonly crew: Crew;
    readonly loss: eShipLoss | null;
    readonly lossAt: number | null;
    readonly reactorLost: boolean;
    readonly air: number;
}

interface SensorReadout
{
    readonly radar: IRadarState;
    readonly contacts: IContactPicture;
}

/** One commissioned hull. Crew, loss and ship services outlive the last usable weapon. */
export class SpaceShip implements IVessel
{
    private readonly _id: number;
    private readonly _identity: ShipIdentity;
    private readonly _units: ShipUnits;
    private readonly _ew: ShipEw;
    private readonly _wcs: WeaponControlSystem;
    private readonly _weaponSignals = new WeaponSignals();
    private _engagement: { picture: TacticalPicture; observer: Vec2 } | null = null;
    private readonly _transponder = new Transponder();
    private readonly _beacon = new DistressBeacon();
    private readonly _sensors: SensorReadout;
    private readonly _repairDifficulty: eRepairDifficulty;
    private readonly _emitters: Readonly<Record<ShipEmitter, IFingerprint>>;
    private _lastInterrogation = -Infinity;
    private _ownRounds: readonly RoundTelemetry[] = Object.freeze([]);
    private _controller: Controller;
    private _helm: FlightState;
    private _power = ePowerState.On;
    private _loss: eShipLoss | null = null;
    private _lossAt: number | null = null;
    private _reactorLost = false;
    private _lastHit: UnitChange | null = null;
    private _air = 1;
    private _airLossRate = 0;
    private _crew: Crew = Object.freeze({ status: eCrewStatus.Aboard, evacuationAt: null, resolvedAt: null });

    public constructor(...args: [id: number, registration: ShipRegistration, helm: FlightState, controller: Controller, manual: boolean]
        | [source: SpaceShip, controller: Controller, random: (purpose: eStreamPurpose) => () => number])
    {
        if (args.length === 3)
        {
            const [source, controller, random] = args;
            this._controller = controller;
            this._helm = cloneHelm(source._helm);
            this._units = copyUnits(source._units, random);
            const cms = this._units.avionics.cms;
            this._sensors = { radar: cms.Controls, contacts: cms.Picture };
            this._wcs = source._wcs.Clone();
            this._weaponSignals = source._weaponSignals.Clone();
            this._transponder = source._transponder.Clone();
            this._beacon = source._beacon.Clone();
            this._crew = Object.freeze({ ...source._crew });
            this._id = source._id;
            this._identity = structuredClone(source._identity);
            this._ew = structuredClone(source._ew);
            this._repairDifficulty = source._repairDifficulty;
            this._emitters = source._emitters;
            this._lastInterrogation = source._lastInterrogation;
            this._ownRounds = source._ownRounds;
            this._power = source._power;
            this._loss = source._loss;
            this._lossAt = source._lossAt;
            this._reactorLost = source._reactorLost;
            this._lastHit = structuredClone(source._lastHit);
            this._air = source._air;
            this._airLossRate = source._airLossRate;
            return;
        }
        const [id, registration, helm, controller, manual] = args;
        const blueprint = helm.blueprint;
        if (registration.blueprint && registration.blueprint !== blueprint)
            throw new Error(`Ship ${id}: the supplied helm and equipment must use the same blueprint (${helm.blueprint.id}, ${registration.blueprint.id})`);
        this._id = id;
        this._identity = {
            name: registration.name ?? blueprint.name.split('-class ')[0],
            shipType: blueprint.shipType,
            pennant: pennantOf(blueprint.shipType, registration.hullNumber),
            rank: rankOf(massBudget(blueprint).wet),
            side: registration.side,
        };
        const hull = `${this._identity.side}:${this._identity.pennant}:${this._identity.name}`;
        this._emitters = Object.freeze({
            [eEmitterKind.Radar]: Emission.Fingerprint(hull, eEmitterKind.Radar),
            [eEmitterKind.FireControl]: Emission.Fingerprint(hull, eEmitterKind.FireControl),
            [eEmitterKind.Jammer]: Emission.Fingerprint(hull, eEmitterKind.Jammer),
            [eEmitterKind.Iff]: Emission.Fingerprint(hull, eEmitterKind.Iff),
            [eEmitterKind.Transponder]: Emission.Fingerprint(hull, eEmitterKind.Transponder),
            [eEmitterKind.Datalink]: Emission.Fingerprint(hull, eEmitterKind.Datalink),
        });
        for (const fingerprint of Object.values(this._emitters)) Object.freeze(fingerprint);
        this._helm = helm;
        this._controller = controller;
        this._repairDifficulty = registration.repairDifficulty ?? eRepairDifficulty.Normal;
        this._units = unitsFromBlueprint(blueprint, registration.receivers);
        this._wcs = new WeaponControlSystem(id, blueprint.tubeSize);
        this._ew = { jammer: false, drfm: { ghosts: [], duration_s: 0, until: 0, ready: 0, requested: false, activations: 0 } };
        const { cms, comms } = this._units.avionics;
        cms.Search.SetDisplay(manual);
        cms.Search.SetMti(!manual);
        comms.Tune(BandPlan.NetOf(registration.side));
        this._sensors = { radar: cms.Controls, contacts: cms.Picture };
    }

    public Clone(controller: Controller, random: (purpose: eStreamPurpose) => () => number): SpaceShip
    {
        if (controller === this._controller) throw new Error('A branch needs an independent controller');
        return new SpaceShip(this, controller, random);
    }

    public CaptureMotion(): VesselMotion
    {
        const { pos, vel } = this._helm.s;
        return { pos: { ...pos }, vel: { ...vel } };
    }

    public get Sections(): readonly ISectionIntegrity[] { return this._units.hull.structure.Frames; }
    public get Destroyed(): boolean { return this._units.hull.structure.destroyed; }
    public get Hull(): number { return this._units.hull.structure.integrityFraction * WEAPON_TUNING.hull.points; }

    /* eslint-disable @typescript-eslint/naming-convention -- Existing ship read contracts shared with flight, sector and bridge. */
    public get id(): number { return this._id; }
    public get identity(): ShipIdentity { return this._identity; }
    public get blueprint(): ShipBlueprint { return this._helm.blueprint; }
    public get helm(): FlightState { return this._helm; }
    public get units(): ShipUnits { return this._units; }
    public get ew(): ShipEw { return this._ew; }
    public get transponder(): Transponder { return this._transponder; }
    public get beacon(): DistressBeacon { return this._beacon; }
    public get sensors(): SensorReadout { return this._sensors; }
    public get rwr(): IRwr { return this._units.avionics.cms.Esm.Rwr; }
    public get repairDifficulty(): eRepairDifficulty { return this._repairDifficulty; }
    public get controller(): Controller { return this._controller; }
    public get power(): ePowerState { return this._power; }
    public get loss(): eShipLoss | null { return this._loss; }
    public get lossAt(): number | null { return this._lossAt; }
    public get reactorLost(): boolean { return this._reactorLost; }
    public get lastHit(): UnitChange | null { return this._lastHit; }
    public get air(): number { return this._air; }
    public get airLossRate(): number { return this._airLossRate; }
    public get crew(): Crew { return this._crew; }
    /* eslint-enable @typescript-eslint/naming-convention */

    public CreateStatus(): ShipStatus
    {
        return Object.freeze({ hull: this.Hull, sections: Object.freeze({ ...this._units.hull.structure.sections }), destroyed: this.Destroyed, crew: this._crew, loss: this._loss,
            lossAt: this._lossAt, reactorLost: this._reactorLost, air: this._air });
    }

    public Sense(context: ISenseContext, time: number, dt: number): IEchoTransfer | null
    {
        const transfer = this.Cms.Update(context, time, dt);
        if (transfer) this._wcs.FollowEcho(transfer);
        return transfer;
    }

    public get Emitters(): Readonly<Record<ShipEmitter, IFingerprint>> { return this._emitters; }
    public get LastInterrogation(): number { return this._lastInterrogation; }
    public InterrogateAt(time: number): void { this._lastInterrogation = time; }

    public get Cms(): Cms { return this._units.avionics.cms; }
    public get Wcs(): WeaponControlView { return this._wcs.CreateView(); }

    public Reservations(): ReadonlySet<number>
    {
        const numbers = new Set(this._ownRounds.map(round => round.trackNumber));
        const lock = this.Cms.FireControl.LockedTrack;
        if (lock !== null) numbers.add(lock);
        this._wcs.ReserveNumbers(numbers);
        return numbers;
    }

    public PublishPicture(time: number): TacticalPicture
    {
        return this.Cms.Publish(this.id, time, !this.Destroyed, number => fireControlTrack(this, number, time) !== undefined);
    }

    /** Loss of shipboard reception cancels every uncommitted shot. */
    public StopReception(): void
    {
        this.Cms.StopReception();
        this._engagement = null;
        this._wcs.CancelAll();
    }

    /** One post-sense publication for the entire release and support pass. */
    public OperateWeapons(time: number): readonly LaunchRecord[]
    {
        if (this.Destroyed) return [];
        const picture = this._wcs.Pending || this._ownRounds.length ? this.PublishPicture(time) : null;
        this._engagement = picture && { picture, observer: { ...this._helm.s.pos } };
        const released = picture && this._wcs.Pending ? this._wcs.Update(this._helm.s, picture, this.Bay) : [];
        this.Bay.Update(time);
        return released;
    }

    public get WeaponSignals(): readonly WeaponSignal[] { return this._weaponSignals.Current; }
    public BeginWeaponStep(): void { this._weaponSignals.BeginStep(); }
    public ReportFlash(time: number, flash: IWeaponFlash): void { this._weaponSignals.Flash(time, flash); }

    public Defend(time: number, dt: number, draw: () => number): readonly DefenceAttempt[]
    {
        if (this.Destroyed) return [];
        const continuing = this.Pds.Firing;
        const attempts = this.Pds.Update(time, dt, this.Cms.effectiveness() > 0 ? this.Cms.Defence : [], draw);
        if (!continuing && this.Pds.Firing) this._weaponSignals.OpenFire(time - dt);
        return attempts;
    }

    public SupportFor(request: RoundRequest): GuidanceUpdate | null
    {
        if (!this._engagement || this.Destroyed || this.Cms.effectiveness() <= 0) return null;
        const { picture, observer } = this._engagement;
        return this._wcs.SupportFor(picture, request, observer);
    }

    public get Pds(): PointDefence { return this._units.weapons.pds; }
    public get Cmee(): CountermeasureEjectionEquipment { return this._units.weapons.cmee; }
    public get Bay(): MissionBay { return this._units.weapons.bay; }

    public ReceiveRounds(type: TorpedoType, count: number): number
    {
        return this.Destroyed ? 0 : this.Bay.Receive(type, count);
    }

    public get OwnRounds(): readonly RoundTelemetry[] { return this._ownRounds; }

    public PublishTelemetry(rounds: readonly RoundTelemetry[]): void
    {
        if (rounds.some(round => round.ownerId !== this._id)) throw new Error('Foreign telemetry');
        this._engagement = null;
        this._ownRounds = Object.freeze([...rounds]);
    }

    public AssignController(controller: Controller): void
    {
        if (!this.Destroyed) this._controller = controller;
    }

    public InstallHelm(helm: FlightState): void
    {
        if (helm.blueprint !== this.blueprint) throw new Error('Helm belongs to a different design');
        this._helm = helm;
    }

    public ApplyDamage(points: number, draw: () => number, from: Vec2, time: number, pose: FlightState['s']): HitResult | null
    {
        return applyShipDamage(this, points, draw, from, time, pose);
    }

    public RecordHit(hit: UnitChange): void { this._lastHit = hit; }
    public RecordPower(power: ePowerState): void { this._power = power; }

    public SetAirReserve(fraction: number, leak = this._airLossRate): void
    {
        if (this.Destroyed) return;
        this._air = Math.max(0, Math.min(1, fraction));
        this._airLossRate = Math.max(0, leak);
    }

    public Lose(loss: eShipLoss, time: number): void
    {
        if (this._loss !== null) return;
        this._units.hull.structure.Destroy();
        this._loss = loss;
        this._lossAt = time;
        const fatal = loss === eShipLoss.Reactor || loss === eShipLoss.Bow;
        this._crew = Object.freeze({ status: fatal ? eCrewStatus.Dead : eCrewStatus.Evacuating,
            evacuationAt: null, resolvedAt: fatal ? time : null });
        if (loss === eShipLoss.Reactor) this._reactorLost = true;
        this._transponder.Switch(false);
        this._beacon.Switch(false);
        applyUnitConsequences(this);
    }

    public DestroyReactor(): void { this._reactorLost = true; }

    public ScheduleEvacuation(deadline: number): number
    {
        if (this._crew.status !== eCrewStatus.Evacuating) throw new Error('No evacuation in progress');
        if (this._crew.evacuationAt !== null) return this._crew.evacuationAt;
        this._crew = Object.freeze({ ...this._crew, evacuationAt: deadline });
        return deadline;
    }

    /** A coarse step crossing the deadline reports the exact time it was reached. */
    public ResolveEvacuation(time: number): number | null
    {
        const deadline = this._crew.evacuationAt;
        if (this._crew.status !== eCrewStatus.Evacuating || deadline === null || deadline > time) return null;
        this._crew = Object.freeze({ ...this._crew, status: eCrewStatus.Evacuated, resolvedAt: deadline });
        return deadline;
    }

    public ApplyOrder(order: Order, time = this._helm.timeTicks / TICKS_PER_SECOND, cruise_km = Infinity): void
    {
        const helm = this._helm;
        if (this.Destroyed) return;
        const nav = this.units.flight.computer.effectiveness();
        if (nav < 1 && (order.kind === 'station' || order.kind === 'rendezvous' || order.kind === 'goTo' || order.kind === 'addPoint' || order.kind === 'course' || order.kind === 'toggleCourse')) return;
        if (nav === 0 && order.kind === 'stop') return;
        if (order.kind === 'goTo' || order.kind === 'addPoint')
        {
            const limit = orderSpeedLimit(helm.flight.view(helm.s).accel, order.viewRadius_km, cruise_km);
            if (order.kind === 'goTo') goToPoint(helm, order.point, limit);
            else addRoutePoint(helm, order.point, limit);
        }
        else if (order.kind === 'course')
        {
            // No order is faster than the cruise speed of the design. A weak engine only takes longer.
            orderCourse(helm, clampLength(order.velocity, orderSpeedLimit(designAcceleration(this.blueprint), undefined, cruise_km)));
        }
        else if (order.kind === 'rendezvous') orderRendezvous(helm, order.point, order.velocity);
        else if (order.kind === 'station') orderStation(helm, order.leader, order.point, order.velocity, order.speed, order.interval, order.followAcceleration);
        else if (order.kind === 'stop') orderStop(helm);
        else if (order.kind === 'coast') orderCoast(helm);
        else if (order.kind === 'toggleCourse') toggleKeepCourse(helm);
        else if (order.kind === 'radar')
        {
            if (order.on && this.Cms.effectiveness() === 0) return;
            const on = order.on && radarEffectiveness(this) > 0;
            if (this.sensors.radar.on && !on)
            {
                for (const track of this.sensors.contacts.Records) track.iff = undefined;
            }
            this.units.avionics.radar.SetOn(on);
        }
        else if (order.kind === 'fireControl')
        {
            const fireControl = this.units.avionics.fireControl;
            if (!order.on || this.Cms.effectiveness() > 0) fireControl.Arm(order.on && fireControlEffectiveness(this) > 0);
        }
        else if (order.kind === 'channel') this.units.avionics.radar.SetChannel(order.channel);
        else if (order.kind === 'mti') this.units.avionics.radar.SetMti(order.on);
        else if (order.kind === 'radarRange') this.units.avionics.radar.SetRange(order.km);
        // The transponder shares the SOS beacon's battery. It answers with the power plant down.
        else if (order.kind === 'transponder') this.transponder.Switch(order.on);
        else if (order.kind === 'jammer') this.ew.jammer = order.on && ewEffectiveness(this) > 0 && ewSuite(this).jammer.power_kW > 0;
        else if (order.kind === 'drfm') this.ew.drfm.requested = ewEffectiveness(this) > 0 && ewSuite(this).drfmGhosts > 0;
        else if (order.kind === 'chaff') this.Cmee.Start();
        else if (order.kind === 'lock')
        {
            const target = this.sensors.radar.fireControlOn ? fireControlTrack(this, order.track, time) : undefined;
            if (order.reference !== undefined && target?.reference !== order.reference) return;
            this.units.avionics.fireControl.Lock(target?.number ?? null, target?.reference);
        }
        else if (order.kind === 'tubeLoad') this.Bay.Select(order.tube, order.type);
        else if (order.kind === 'launch' || order.kind === 'salvo')
            this._wcs.Submit(order, this.PublishPicture(time), this.Bay);
        else if (order.kind === 'sos')
        {
            this.beacon.Switch(!this.Destroyed);
        }
        else if (order.kind === 'clearMemory')
        {
            // A contact no sensor holds is a remembered position coasting with no plot (DR, DATUM).
            const contacts = this.sensors.contacts;
            // ...and every KIA: a wreck seen to blow, nothing to fight.
            const forget = (track: ContactRecord): boolean => (track.pos !== null && track.status === eTrackStatus.Coasting) || track.assessment === eAssessment.Kia;
            contacts.ClearStale((track) =>
            {
                if (!forget(track)) return true;
                const control = this.units.avionics.fireControl;
                if (control.LockedTrack === track.number) control.Lock(null);
                if (this._wcs.Salvo?.track === track.number) this._wcs.CancelSalvo();
                return false;
            });
        }
    }
}
