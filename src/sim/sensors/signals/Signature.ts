// What one object gives away on a tick, frozen in the encounter's
// snapshot after flight. Sensors read only this: radar cross-section, infrared, and the emitters
// it carries (radar on a channel, noise jammer, DRFM false targets).
import { angleOf, sub, wrapAngle, type Vec2 } from '../../vec';
import { shadowed, type SpaceObject } from '../../environment';
import type { IEmitterParams } from './Emission';
import { RadarEquation, type IIllumination } from '../radar/RadarEquation';
import { SensorTuning } from '../SensorTuning';
import { eEmitterKind, type eBroadcastRole, type eObjectKind, type eSpectralClass } from '../enums';
import type { ICooperativeReport } from '../picture/IContactPicture';
import type { ShipBlueprint } from '../../blueprints';
import { eShipType } from '../../ship/enums';

export const RadiansPerDegree = Math.PI / 180;

/**
 * One transmission on the air this tick: what ESM hears. Its power
 * sets how far it is heard; its parameters are the transmitting unit's own (model and fingerprint).
 */
export interface ITransmission
{
    kind: eEmitterKind;
    power: number;
    params: IEmitterParams;
    /** A noise emitter's band, MHz: its noise raises every ESM channel inside it (LinkMargin.EsmJamToNoise). */
    bandwidth_MHz?: number;
    /** A reactive shipboard radar jammer tunes onto radar bands (RadarEquation.JammingTowards), not only its nominal ESM fingerprint band. */
    reactive?: boolean;
    /** An addressed emission (a LOCK): only this receiver's ESM hears it. */
    receiverId?: number;
    /** Physical cone during loss of tracking. No addressed receiver and no attack attribution. */
    cone?: { bearing: number; halfWidth: number };
    /** A beam held on one receiver (an active seeker homing): that receiver hears this power, everyone else `power`. */
    boresight?: { receiverId: number; power: number };
}

/** One DRFM false target: offsets from the jamming ship, as our radar would measure them. */
export interface IDrfmGhost
{
    /** Stable association key of the false target: its tracks grow like real ones. */
    key: number;
    range_km: number;
    radial_kms: number;
    bearing: number;
}

export interface ISignature
{
    /** Private catalogue sample for an actual observation. A wreck retains only its design. */
    readonly blueprintId?: string;
    readonly wreck?: boolean;
    /** Public game label carried by an active radio transmission. Silent objects reveal no label. */
    broadcastRole?: eBroadcastRole;
    id: number;
    kind: eObjectKind;
    pos: Vec2;
    vel: Vec2;
    heading: number;
    /** Radar cross-section, m² (a ship's: in profile). */
    rcs: number;
    /** Apparent extent of a cloud of radar reflectors, km. Other echoes are points. */
    cloudRadius_km?: number;
    /** Ships only: the cross-section depends on aspect (nose 1×, beam 3×). */
    aspectDependent: boolean;
    /** Infrared relative to a full main-drive plume: the plume, or a flare, plus the radiators. */
    ir: number;
    /** The spectrum of its brightest heat source; null for a cold object. */
    irClass?: eSpectralClass | null;
    /** Everything it transmits this tick (ESM). */
    transmissions?: ITransmission[];
    /** Its transponder's reply on the air: decoded by every ESM that hears the burst. */
    reply?: ICooperativeReport;
    /** Main-drive throttle, 0–1: our own plume closes the stern cone (baffles). */
    throttle: number;
    /**
     * Its search transmitter on the air: `power` is its ESM power (RadarEquation.EsmPowerOf); the illumination (watts over the frame's solid angle) lights targets
     * for passive radar.
     */
    radar: ({ power: number; channel: number } & IIllumination) | null;
    /** An addressed fire-control emission. Only this receiver's ESM samples it. */
    directedRadar?: { receiverId: number; power: number };
    /** Noise jammer on the air: its noise density, W/Hz of effective radiated power (RadarEquation.JammerDensity); 0 off. */
    jammer: number;
    /** Active DRFM false targets, or null. */
    drfm: IDrfmGhost[] | null;
    /** The first timed reply pulls the skin return. Output is a fraction of the broadside return, capped by saturated EIRP. */
    markerMotion?: { readonly age_s: number; readonly duration_s: number; readonly power?: number; readonly eirp_W?: number };
    /** A torpedo's launching ship: it knows its own torpedoes over the datalink, not as contacts. */
    ownerId?: number;
}

/** Physical projections at a receiver. Published contacts carry no signature reference. */
export class Signature
{
    private constructor() {}

    /** Directional exposure is a property of the transmission, independent of who listens. */
    public static ReachesReceiver(signal: ITransmission, from: Vec2, id: number, pos: Vec2): boolean
    {
        if (signal.receiverId !== undefined && signal.receiverId !== id) return false;
        const beam = signal.cone;
        return !beam || Math.abs(wrapAngle(angleOf(sub(pos, from)) - beam.bearing)) <= beam.halfWidth;
    }

    /**
     * Whatever adds noise to a receiver there: jammers, and other search sets on its carrier if it has one.
     * A common noise field for search, fire control and passive radar.
     */
    public static NoiseSources(others: readonly ISignature[], bodies: readonly SpaceObject[], receiver: Vec2, carrier_GHz?: number): ISignature[]
    {
        return others.filter(other => (other.jammer > 0 || carrier_GHz !== undefined && RadarEquation.SharesCarrier(other.radar, carrier_GHz))
            && !shadowed(bodies, receiver, other.pos, other.id));
    }

    /** Radar cross-section seen from `observer`, m²: aspect-dependent for ships (the profile is beam-on). */
    public static CrossSection(target: ISignature, observer: Vec2): number
    {
        if (!target.aspectDependent) return target.rcs;
        const lineOfSight = angleOf(sub(observer, target.pos));
        const off = Math.abs(Math.sin(wrapAngle(lineOfSight - target.heading)));
        const { nose, beam } = SensorTuning.rcs;
        return target.rcs * (nose + (beam - nose) * off) / beam;
    }

    /** Is a bearing in our own stern cone while the drive burns? */
    public static InBaffles(own: ISignature, bearing: number): boolean
    {
        if (own.throttle <= 0) return false;
        const astern = wrapAngle(bearing - (own.heading + Math.PI));
        return Math.abs(astern) <= SensorTuning.baffle_deg * RadiansPerDegree;
    }

    /** Radial velocity of `target` seen from `own`, km/s, positive opening. */
    public static RadialVelocity(own: Pick<ISignature, 'pos' | 'vel'>, target: { pos: Vec2; vel: Vec2 }): number
    {
        const dx = target.pos.x - own.pos.x;
        const dy = target.pos.y - own.pos.y;
        const range = Math.hypot(dx, dy);
        if (range === 0) return 0;
        return ((target.vel.x - own.vel.x) * dx + (target.vel.y - own.vel.y) * dy) / range;
    }

    /** Hulls built to commercial standards: no radar-absorbent skin. */
    private static readonly BareHulls: ReadonlySet<eShipType> = new Set([eShipType.Merchant, eShipType.Auxiliary]);

    /**
     * A hull's radar cross-section in profile, m²: its silhouette (length × diameter × shape factor)
     * times its skin's reflectivity, radar-absorbent on warships, bare on merchants and auxiliaries.
     */
    public static HullRcs(bp: ShipBlueprint): number
    {
        const { shapeFactor, coating, bare } = SensorTuning.rcs;
        const geometry = bp.massGeometry;
        return geometry.dryLength_m * 2 * geometry.tankRadius_m * shapeFactor * (Signature.BareHulls.has(bp.shipType) ? bare : coating);
    }
}
