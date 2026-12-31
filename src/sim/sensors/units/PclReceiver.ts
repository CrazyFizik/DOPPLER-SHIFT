import { CmsTuning } from './CmsTuning';
import { eStreamPurpose } from '../../enums';
import { SubSystem, type UnitSpec } from '../../ship/subsystem';
import type { ObservationBuffer } from '../ObservationBuffer';
import { type ISensorUnitSpec, SensorSuite, type IPclDirectReceiver } from '../catalog/SensorSuite';
import type { ISensor } from './ISensor';
import { PclIntegration } from './PclIntegration';
import type { ISenseContext } from './ISenseContext';
import type { ContactRecord } from '../picture/ContactRecord';
import { ContactQueries, type IBearingCandidate } from '../picture/ContactQueries';
import { add, angleOf, dot, length, normalize, sub, type Vec2 } from '../../vec';
import type { IRadarPlot } from '../radar/RadarEcho';
import { MarkerMotion } from '../MarkerMotion';
import { DetectionChances } from '../DetectionChances';
import { Signature, RadiansPerDegree, type ISignature } from '../signals/Signature';
import { Detection } from '../signals/Detection';
import { RadarEquation } from '../radar/RadarEquation';
import { LinkMargin } from '../LinkMargin';
import type { ISensorCell } from '../Observation';
import { SensorTuning } from '../SensorTuning';
import { shadowed, type SpaceObject } from '../../environment';
import { EmitterActivity } from '../picture/EmitterActivity';
import { eCategory, eEmitterKind, eTrackMode, eBroadcastRole, eRangeSensor, eObservationChannel, eTrackSource } from '../enums';
import { DirectionFinder } from '../signals/DirectionFinder';
import { PclGeometry, type IPclFix, type IPclReference } from './PclGeometry';

/** The passive coherent location receiver: bistatic plots from other ships' radars. */
export class PclReceiver extends SubSystem<UnitSpec & { set: ISensorUnitSpec }> implements ISensor
{
    private static readonly SpeedEnvelopeSigma = 3;
    private _integration = new PclIntegration();

    public Forget(): void { this._integration.Clear(); }

    /** Match a direct pulse against independently ranged tracks. */
    public Observe(context: ISenseContext, time: number, dt: number, log: ObservationBuffer): void
    {
        PclReceiver.Receive(context.Own, context.Others, context.PclEffectiveness, dt, context.Random(eStreamPurpose.Passive),
            context.Contacts, time, this.spec.set.directReceiver, log, context.Bodies, this._integration);
    }

    public override copy(): PclReceiver
    {
        const copy = this.copyStateTo(new PclReceiver(this.spec));
        copy._integration = this._integration.Copy();
        return copy;
    }

    /** The latest fix must be independent of this passive fix. A bearing never renews it. */
    private static IndependentReference(track: ContactRecord, time: number): boolean
    {
        if (track.pos === null || track.nContacts > 1) return false;
        const radar = track.sourceSeen[eTrackSource.Radar] ?? -Infinity;
        const told = track.navigationAt ?? -Infinity;
        const passive = track.sourceSeen[eTrackSource.Passive] ?? -Infinity;
        return radar >= passive && radar <= time && ContactQueries.HasRecentSource(track, eTrackSource.Radar, time)
            || told >= passive && told <= time && time - told <= SensorTuning.passive.referenceAge_s;
    }

    /** A separate radar bearing can veto a match even when it has no range of its own. */
    private static IlluminatorTrack(candidates: readonly IBearingCandidate[], emitters: readonly IBearingCandidate[],
        bearing: number, err: number): ContactRecord | undefined
    {
        const found = ContactQueries.OnBearing(candidates, bearing, err);
        if (found.length !== 1) return undefined;
        const track = found[0];
        if (track.mode === eTrackMode.Datum) return undefined;
        if (track.categorySure && (track.category === eCategory.Rock || track.category === eCategory.Debris)) return undefined;
        if (emitters.some(other => other.track !== track && ContactQueries.Matches(bearing, err, other.bearing, other.sigma))) return undefined;
        return track;
    }

    /** Only a unique independent match can add a speed envelope to the geometric error. */
    private static SpeedEnvelope(candidates: readonly IBearingCandidate[], time: number, bearing: number,
        errBearing: number, position: Vec2, fix: IPclFix): number
    {
        const positionError = Math.hypot(fix.errAlong, fix.errCross);
        const independent = ContactQueries.OnBearing(candidates, bearing, errBearing).filter(candidate =>
        {
            const at = ContactQueries.Position(candidate, time)!;
            const sigma = Math.hypot(ContactQueries.ErrorAt(candidate, time, candidate.uncertainty), positionError);
            return length(sub(at, position)) <= Math.sqrt(CmsTuning.Gate) * sigma;
        });
        if (independent.length !== 1) return 0;
        const held = independent[0];
        return length(held.vel) + PclReceiver.SpeedEnvelopeSigma * Math.sqrt(2 * held.velocityVariance);
    }

    /** Time the echo against a charted, reported or independently ranged transmitter. */
    public static Receive(own: ISignature, others: readonly ISignature[], effectiveness: number, dt: number,
        random: () => number, tracks: readonly ContactRecord[], time: number,
        directReceiver: IPclDirectReceiver = SensorSuite.Models.pcl77.directReceiver!, log?: ObservationBuffer, bodies: readonly SpaceObject[] = [],
        integration?: PclIntegration): IRadarPlot[]
    {
        if (effectiveness <= 0 || dt <= 0)
        {
            integration?.Clear();
            return [];
        }
        const threshold = Detection.Threshold(SensorTuning.radar.pfa);
        const plots: IRadarPlot[] = [];
        // Only build the reference candidates when a completed window needs them.
        let lit: IBearingCandidate[] | undefined;
        let emitters: IBearingCandidate[] | undefined;
        for (const [look, illuminator] of others.entries())
        {
            if (!illuminator.radar || illuminator.radar.power <= 0 || illuminator.radar.power_W <= 0) continue;
            // A shadowed illuminator's direct pulse is not heard: no reference, no echoes placed.
            if (shadowed(bodies, illuminator.pos, own.pos, illuminator.id)) continue;
            const charted = illuminator.broadcastRole === eBroadcastRole.Nav;
            let held: ContactRecord | undefined;
            // PCL times every echo against the direct pulse on its own channel, independently of ESM. A chart
            // tells where a beacon stands. It cannot stand in for a pulse that never arrives.
            const direct = sub(illuminator.pos, own.pos);
            const directRange = length(direct);
            const margin = LinkMargin.Direct(directRange, illuminator.radar.power, directReceiver, effectiveness);
            if (!(margin > 0)) continue;
            const energy = integration?.Integrate(illuminator, others, own.pos, bodies, time, dt, effectiveness, random);
            if (integration && !energy) continue;
            const reference = LinkMargin.Heard(margin);
            if (!DetectionChances.Worth(reference)) continue;
            if (!charted)
            {
                const err = DirectionFinder.Error_rad(directReceiver.dfAntennas, directReceiver.bearingFloor_deg, margin);
                lit ??= ContactQueries.Candidates(tracks, own.pos, time, track => PclReceiver.IndependentReference(track, time));
                emitters ??= ContactQueries.Candidates(tracks, own.pos, time,
                    track => EmitterActivity.Emitters(track, time).includes(eEmitterKind.Radar));
                held = PclReceiver.IlluminatorTrack(lit, emitters, angleOf(direct), err);
                if (!held) continue;
            }
            // Each illuminator's echoes come through the receiver's beam at that illuminator's carrier.
            const period = RadarEquation.PassiveLook_s(illuminator.radar);
            log?.Configure(eObservationChannel.Passive, PclReceiver.Cell(illuminator.radar.band_GHz, period));
            const fullEnergy = illuminator.radar.power_W * period / illuminator.radar.solidAngle_sr;
            // Every other set on the illuminator's carrier drowns its echoes as a jammer does.
            const carrier = RadarEquation.Carrier_GHz(illuminator.radar.band_GHz, illuminator.radar.channel);
            const noise = Signature.NoiseSources(others, bodies, own.pos, carrier)
                .map(source => source === illuminator ? { ...source, radar: null } : source);
            let belief: IPclReference | undefined;
            for (const target of others)
            {
                // A standalone calculation supplies its exposure directly. A fitted unit accumulates visible intervals.
                const share = energy ? (energy.get(target.id) ?? 0) / fullEnergy : effectiveness * Math.min(1, dt / period);
                // A charted aid supplies the reference pulse and already has a fixed chart symbol.
                if (target === illuminator || target.broadcastRole === eBroadcastRole.Nav || !(share > 0)) continue;
                // Both legs must be clear: the illuminator lights the target, the target's echo reaches us.
                if (shadowed(bodies, illuminator.pos, target.pos, illuminator.id, target.id) || shadowed(bodies, target.pos, own.pos, target.id)) continue;
                const toTarget = length(sub(target.pos, illuminator.pos));
                const offset = sub(target.pos, own.pos);
                const range = length(offset);
                if (toTarget === 0 || range === 0) continue;
                const pcl = SensorTuning.passive;
                // Canonical bistatic DRFM: a repeater delays the illuminator's pulse by 2·Δr and shifts
                // its Doppler by 2·Δv along the true bistatic path rather than aiming at a silent listener.
                const skinDiff = toTarget + range - directRange;
                const skinRcs = Signature.CrossSection(target, illuminator.pos);
                const capture = MarkerMotion.Capture(target, illuminator.pos);
                const ghost = capture ? MarkerMotion.Sample(capture, target.markerMotion) : null;
                const ghostDelay = ghost ? 2 * ghost.range_km : 0;
                const ghostRate = ghost ? 2 * ghost.radial_kms : 0;
                const candidates: { id: number; pathDiff: number; rateBias: number; rcs: number; spoofed: boolean }[] = [];
                if (ghost && Math.abs(ghostDelay) <= pcl.rangeResolution_km)
                {
                    candidates.push({ id: target.id, pathDiff: skinDiff + ghostDelay, rateBias: ghostRate,
                        rcs: MarkerMotion.Power(target), spoofed: true });
                }
                else
                {
                    candidates.push({ id: target.id, pathDiff: skinDiff, rateBias: 0, rcs: skinRcs, spoofed: false });
                    if (ghost)
                    {
                        candidates.push({ id: ghost.key, pathDiff: skinDiff + ghostDelay, rateBias: ghostRate,
                            rcs: MarkerMotion.Power(target), spoofed: true });
                    }
                }
                // The receiver's beam on this echo collects the noise jammers in it, as a search radar's does.
                const jamToNoise = RadarEquation.JammingTowards(SensorTuning.passive, own.pos, noise, angleOf(offset), PclReceiver.Beam_rad(illuminator.radar.band_GHz) / 2, carrier);
                const perRcs = LinkMargin.Bistatic(illuminator.radar, toTarget, range, share, jamToNoise);
                const beam = PclReceiver.Beam_rad(illuminator.radar.band_GHz);
                const alignment = pcl.bearingAccuracy_deg * RadiansPerDegree;
                const bearing = angleOf(offset);
                const nIt = normalize(sub(target.pos, illuminator.pos));
                const nRt = normalize(offset);
                const nRi = normalize(sub(illuminator.pos, own.pos));
                const basePathRate = dot(add(nIt, nRt), target.vel) - dot(add(nIt, nRi), illuminator.vel)
                    - dot(sub(nRt, nRi), own.vel);

                for (const candidate of candidates)
                {
                    // An unresolved direct pulse supplies no echo detection trial.
                    if (candidate.pathDiff < pcl.rangeResolution_km) continue;
                    const snr = perRcs * candidate.rcs;
                    // The echo is timed against the direct pulse, so both have to come through.
                    const chance = reference * Detection.Probability(snr, threshold);
                    if (!DetectionChances.Worth(chance))
                    {
                        log?.Miss(eObservationChannel.Passive, candidate.id, snr, bearing, chance);
                        continue;
                    }
                    // The detector's excess over the threshold: exponential with the echo's mean power (Swerling I).
                    const amplitude = threshold - (1 + snr) * Math.log(Math.max(random(), Number.MIN_VALUE));
                    // What is measured: the delay (as a path difference) and the bearing.
                    const timingNoise = pcl.rangeResolution_km / Math.sqrt(2 * snr);
                    const bearingNoise = RadarEquation.BearingSigma_rad(beam, 0, snr);
                    const delayErr = Math.hypot(pcl.accuracy_km, timingNoise);
                    const errBearing = Math.hypot(alignment, bearingNoise);

                    if (!belief)
                    {
                        const refOffset = sub(held ? ContactQueries.Position(held, time)! : illuminator.pos, own.pos);
                        belief = {
                            offset: refOffset, distance: length(refOffset), err: held ? ContactQueries.ErrorAt(held, time, held.uncertainty) : 0,
                            velocity: held ? held.vel : illuminator.vel,
                            velocityVariance: held ? held.velocityVariance : 0,
                        };
                    }
                    const fix = PclGeometry.Locate(belief, candidate.pathDiff, bearing, delayErr, errBearing);
                    if (!fix) continue;
                    const { measured, pathEstimate, delayGain, rangeBearing_km, errAlong, errCross } = fix;
                    const pos = add(own.pos, fix.pos);
                    // Coherent PCL measures the echo's path-rate relative to the direct signal, not receiver RV:
                    // Δdot = (n_IT+n_RT)·v_T − (n_IT+n_RI)·v_I − (n_RT−n_RI)·v_R + 2·v_drfm.
                    const rateError = pcl.velocityResolution_kms / Math.sqrt(2 * snr);
                    const pathRate = basePathRate + candidate.rateBias;
                    lit ??= ContactQueries.Candidates(tracks, own.pos, time, track => PclReceiver.IndependentReference(track, time));
                    const speed = PclReceiver.SpeedEnvelope(lit, time, bearing, errBearing, pos, fix);
                    const velocityProjection = PclGeometry.Project(fix, belief, own.vel, pathRate, rateError, speed);
                    const plot: IRadarPlot = {
                        kind: eRangeSensor.Passive, chance, look, objectId: candidate.id, pos,
                        ...(candidate.spoofed ? { ghost: 'drfm' } : {}),
                        velocityProjection, delayGain, rangeBearing_km,
                        bearing, range: measured, errAlong, errCross, snr, amplitude,
                        perRcs: LinkMargin.Bistatic(illuminator.radar, Math.max(PclGeometry.MinimumLeg_km, pathEstimate), measured, share, jamToNoise),
                        accuracy_km: Math.hypot(pcl.accuracy_km, measured * alignment), refinement: pcl.refinement,
                    };
                    plots.push(plot);
                    log?.Hit(plot, candidate.spoofed ? { Bearing: bearing, Motion: { pos, vel: target.vel } } : undefined);
                }
            }
        }
        integration?.End(time);
        return plots;
    }

    /** The PCL receiver's beam on an echo at the illuminator's carrier, 0.886 λ/D, rad. */
    public static Beam_rad(band_GHz: number): number
    {
        return RadarEquation.BeamWidth_deg(SensorTuning.passive.arrayWidth_m, band_GHz) * RadiansPerDegree;
    }

    /** The passive radar's look on one illuminator: its integration and its bistatic range, beam and Doppler cell. */
    public static Cell(band_GHz: number, period: number = SensorTuning.passive.integration_s): ISensorCell
    {
        const p = SensorTuning.passive;
        return { Revisit_s: period, Range_km: p.rangeResolution_km, Bearing_rad: PclReceiver.Beam_rad(band_GHz), Radial_kms: p.velocityResolution_kms };
    }
}
