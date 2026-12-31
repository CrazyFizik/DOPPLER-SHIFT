import type { IIffResponse } from '../sensors/picture/ICmsPicture';
import type { ContactRecord } from '../sensors/picture/ContactRecord';
import { ContactQueries } from '../sensors/picture/ContactQueries';
import { crossedInterval } from '../clock';
import { answersSecurely, esmReceiveScale, ewEffectiveness, ewSuite, fireControlEffectiveness, fireControlTrack, interrogate, radarEffectiveness, sensorEffectiveness, type SpaceShip } from '../ship/spaceShip';
import { iffReply } from '../ship/registry';
import { largeBodies, shadowed, stepEnvironment, type Environment, type SpaceObject } from '../environment';
import { FireControlBeam } from '../sensors/radar/FireControlBeam';
import { RadarControls, type ILockAim } from '../sensors/units/RadarControls';
import type { ISenseContext } from '../sensors/units/ISenseContext';
import { RadiansPerDegree, Signature, type ISignature, type ITransmission } from '../sensors/signals/Signature';
import { RadarEquation, type IIllumination } from '../sensors/radar/RadarEquation';
import { Emission, type IFingerprint } from '../sensors/signals/Emission';
import type { IHullFile } from '../sensors/identity/ContactIdentity';
import { SeekerContact } from '../weapons/torpedo/SeekerContact';
import { TorpedoCatalogue } from '../weapons/catalog/TorpedoCatalogue';
import type { ActiveSeeker } from '../weapons/catalog/TorpedoBlueprint';
import { type BridgeReports } from '../weapons/reports/combatReport';
import { radiatorIntensity } from '../ship/electricalBudget';
import { propulsionIntensity } from '../ship/thermalSignature';
import { equipmentTransmissions } from '../ship/electromagneticSignature';
import { SensorTuning } from '../sensors/SensorTuning';
import { add, angleOf, scale, sub, type Vec2 } from '../vec';
import { ePropulsionCycle } from '../ship/enums';
import { eObjectKind, eBroadcastRole, eSpectralClass, eEmitterKind, eSensorUnitKey } from '../sensors/enums';
import { eGuidanceMode } from '../weapons/enums';
import { eStreamPurpose } from '../enums';
import { BandPlan } from '../comms/BandPlan';
import type { Encounter } from './Encounter';
import { streamFor } from './streams';

/** A chaff cloud's radius at `time`, km (0: a point reflector, the cloud model off). */
function chaffRadius(object: { kind: eObjectKind; born?: number }, time: number): number {
  const cloud = SensorTuning.chaffCloud;
  if (!cloud.on || object.kind !== eObjectKind.Chaff || object.born === undefined) return 0;
  return Math.min(cloud.maxRadius_km, cloud.bloom_kms * Math.max(0, time - object.born));
}

/**
 * The hull library: the intelligence files on every hull commissioned in the sector, their
 * identities and their emitters' parameters as recorded (each unit's own deviation). A CMS
 * recognises a hull only by matching what its ESM measured against these. Built once per change
 * of the sector's ships.
 */
export function hullLibrary(encounter: Encounter): readonly IHullFile[] {
  if (encounter.Library) return encounter.Library;
  const files = encounter.ships.map((ship): IHullFile => {
    const units = ship.Emitters;
    const iff = SensorTuning.iff;
    const emitters: IHullFile['emitters'][number][] = [
      { kind: eEmitterKind.Radar, params: Emission.Transmit(ship.blueprint.radar.emission, units[eEmitterKind.Radar]) },
      { kind: eEmitterKind.Iff, params: Emission.Transmit(iff.interrogator[ship.identity.side], units[eEmitterKind.Iff]) },
      { kind: eEmitterKind.Transponder, params: Emission.Transmit(iff.transponder, units[eEmitterKind.Transponder]) },
      { kind: eEmitterKind.Datalink, params: Emission.Transmit(BandPlan.BurstEmission(BandPlan.NetOf(ship.identity.side)), units[eEmitterKind.Datalink]) },
    ];
    if (ship.blueprint.radar.fireControl.emission.prf_kHz > 0) emitters.push({ kind: eEmitterKind.FireControl, params: Emission.Transmit(ship.blueprint.radar.fireControl.emission, units[eEmitterKind.FireControl]) });
    return { source: ship.id, reply: iffReply(ship.identity), blueprintId: ship.blueprint.id, emitters };
  });
  encounter.IndexHulls(files);
  return files;
}

/** All responders transmit. Only a single reply in the measured gate can be decoded. */
function iffAnswer(encounter: Encounter, ship: SpaceShip, track: ContactRecord, time: number, bearings: number[]): IIffResponse | null | undefined {
  const matches = ContactQueries.Gate(track, ship.helm.s.pos, time, bearings);
  let answer: IIffResponse | null | undefined = null;
  for (let index = 0; index < encounter.ships.length; index++) {
    const other = encounter.ships[index];
    if (other === ship || !withinPicture(ship.helm.s.pos, other.helm.s.pos) || !matches(other.helm.s.pos, index)) continue;
    const reply = interrogate(other, ship);
    if (!reply) continue;
    // XPDR can give everyone a full name. Only a second, private path authenticates a fleet mate.
    const secure = !other.transponder.On || answersSecurely(other, ship);
    if (other.transponder.On) other.transponder.Answer(time, other.helm.s.pos, other.helm.s.vel, reply);
    if (secure) other.units.avionics.comms.Burst(time);
    answer = answer === null ? { Source: other.id, Reply: secure ? reply : { ...reply, publicOnly: true } } : undefined;
  }
  return answer;
}

/** Space moves on; dispensers advance their release cycles; DRFM periods start and end. */
export function stepSpace(encounter: Encounter, time: number, dt: number): SpaceObject[] {
  const environment = encounter.environment;
  // Sensors see only survivors. A round can also cross a decoy before it expires during this step.
  const expired: SpaceObject[] = [];
  if (encounter.torpedoes.length) for (const object of environment.objects) {
    if (object.expires === undefined || object.expires > time || object.expires <= time - dt) continue;
    expired.push({ ...object, pos: add(object.pos, scale(object.vel, dt)) });
  }
  stepEnvironment(environment, time, dt);
  for (const ship of encounter.ships) {
    if (ship.Cmee.Busy) ship.Cmee.Advance(environment, ship.helm.s, time, dt, streamFor(encounter, ship.id, eStreamPurpose.Cmee));
    const drfm = ship.ew.drfm;
    const suite = ewSuite(ship);
    if (drfm.requested && time >= drfm.ready && suite.drfmGhosts > 0) {
      const random = streamFor(encounter, ship.id, eStreamPurpose.Ew);
      const d = SensorTuning.drfm;
      drfm.ghosts = Array.from({ length: suite.drfmGhosts }, (_, i) => ({
        key: 1_000_000 + ship.id * 10_000 + drfm.activations * suite.drfmGhosts + i,
        // A repeater answers late, never early: its images stand behind the ship.
        range_km: d.rangeSpread_km * random(),
        radial_kms: d.radialSpread_kms * (2 * random() - 1),
        bearing: 0,
      }));
      drfm.activations++;
      drfm.duration_s = suite.drfmActive_s;
      drfm.until = time + drfm.duration_s;
      drfm.ready = drfm.until + suite.drfmReload_s;
    }
    drfm.requested = false;
    if (time >= drfm.until) drfm.ghosts = [];
  }
  return expired.length ? environment.objects.concat(expired) : environment.objects;
}

/** Radar cross-section in profile, m²: the hull's silhouette times its skin (Signature.HullRcs). */
export function sizeFactor(ship: SpaceShip): number {
  return Signature.HullRcs(ship.blueprint);
}

/** A navigation beacon's ESM power: its peak through its fan beam (every listener lies in its plane). */
function beaconEsmPower(): number {
  const beacon = SensorTuning.beacon;
  return RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(beacon.peakPower_kW, beacon.gain_dBi), SensorTuning.beaconEmission.band_GHz);
}

/** A beacon's illumination for passive radar: its average power over its fan beam's solid angle, every scan. */
export function beaconIllumination(): { power: number } & IIllumination {
  const beacon = SensorTuning.beacon;
  return { power: beaconEsmPower(), power_W: RadarEquation.AveragePower_kW(beacon.peakPower_kW, SensorTuning.beaconEmission) * 1_000,
    solidAngle_sr: 4 * Math.PI / 10 ** (beacon.gain_dBi / 10), frame_s: SensorTuning.radar.scan_s, band_GHz: SensorTuning.beaconEmission.band_GHz };
}

/** A torpedo's active seeker as ESM hears it: through its sidelobes, or its main lobe on the target it homes on. */
function seekerEsmPower(seeker: ActiveSeeker, mainLobe: boolean): number {
  return RadarEquation.EsmPowerOf({ peakPower_kW: seeker.peakPower_kW, aperture_m2: seeker.aperture_m2, emission: seeker.emission }, mainLobe);
}

/** An active seeker's illumination for passive radar: its average power spread over the sky it searches, every scan. */
function seekerIllumination(seeker: ActiveSeeker): { power: number } & IIllumination {
  return { power: seekerEsmPower(seeker, false), power_W: RadarEquation.AveragePower_kW(seeker.peakPower_kW, seeker.emission) * 1_000,
    solidAngle_sr: 4 * Math.PI, frame_s: SensorTuning.radar.scan_s, band_GHz: seeker.emission.band_GHz };
}

/** A jammer buoy's noise at its share of the buoy transmitter. */
const buoyDensity = (share: number): number => RadarEquation.JammerDensity(SensorTuning.buoyJammer, share);

/** A unit made exactly to its model (a torpedo's seeker: one of thousands, nobody keeps its fingerprint). */
const NO_DEVIATION: IFingerprint = { carrier: 0, prf: 0, pulse: 0 };

/** A navigation beacon on its channel, or a jammer buoy's noise: each its own unit. */
function navTransmissions(object: Environment['objects'][number]): ITransmission[] {
  if (object.channel !== undefined) {
    return [{ kind: eEmitterKind.Radar, power: beaconEsmPower(),
      params: Emission.Transmit(SensorTuning.beaconEmission, Emission.Fingerprint(`object:${object.id}`, eEmitterKind.Radar), object.channel + 1) }];
  }
  if (object.jamming) {
    return [{ kind: eEmitterKind.Jammer, power: RadarEquation.JammerEsmPower(SensorTuning.buoyJammer, SensorTuning.buoyEmission.band_GHz, object.jamming), bandwidth_MHz: SensorTuning.buoyJammer.bandwidth_MHz, params: Emission.Transmit(SensorTuning.buoyEmission, Emission.Fingerprint(`object:${object.id}`, eEmitterKind.Jammer)) }];
  }
  return [];
}

/** Whether any active radar or homing seeker is currently illuminating this ship so a DRFM repeater radiates. */
function isIlluminatedByRadar(target: ISignature, snapshot: readonly ISignature[], bodies: readonly SpaceObject[]): boolean {
  const maxRangeSq = SensorTuning.radar.maxRange_km ** 2;
  for (const source of snapshot) {
    if (source.id === target.id || source.ownerId === target.id) continue;
    if (source.directedRadar?.receiverId === target.id) return true;
    if (source.transmissions?.some(tx => tx.kind === eEmitterKind.Seeker && tx.boresight?.receiverId === target.id)) return true;
    if (source.radar && source.radar.power_W > 0) {
      const dx = source.pos.x - target.pos.x, dy = source.pos.y - target.pos.y;
      if (dx * dx + dy * dy <= maxRangeSq && !shadowed(bodies, source.pos, target.pos, target.id)) return true;
    }
  }
  return false;
}

/**
 * Every transmission of a ship this tick: its search radar on its channel, its LOCK (heard
 * by the locked contact only), its noise jammer (or active DRFM repeater under illumination),
 * and the IFF bursts of the last `burst_s`.
 */
function transmissionsOf(ship: SpaceShip, time: number, held: boolean, residual: number | null, drfmRepeating: boolean): ITransmission[] {
  const out = equipmentTransmissions(ship);
  const units = ship.Emitters;
  const radar = ship.sensors.radar;
  const radarPower = radarEffectiveness(ship);
  if (radar.on && radarPower > 0) {
    out.push({ kind: eEmitterKind.Radar, power: RadarEquation.SearchEsmPower(radar.spec, radarPower), params: Emission.Transmit(radar.spec.emission, units[eEmitterKind.Radar], radar.channel + 1) });
  }
  if (held) {
    // Only the object the beam lies on hears the LOCK (none: it lights empty space).
    out.push({ kind: eEmitterKind.FireControl, power: RadarEquation.EsmPowerOf(radar.spec.fireControl, true, fireControlEffectiveness(ship)), receiverId: radar.illuminated ?? NOBODY,
      params: Emission.Transmit(ship.blueprint.radar.fireControl.emission, units[eEmitterKind.FireControl]) });
  }
  if (residual !== null) {
    const fcr = radar.spec.fireControl;
    out.push({ kind: eEmitterKind.FireControl, power: RadarEquation.EsmPowerOf(fcr, true, ship.Cms.FireControl.effectiveness()),
      cone: { bearing: residual, halfWidth: fcr.beamWidth_deg * RadiansPerDegree / 2 },
      params: Emission.Transmit(fcr.emission, units[eEmitterKind.FireControl]) });
  }
  const ew = ewEffectiveness(ship);
  const suite = ewSuite(ship);
  if (ship.ew.jammer && ew > 0) out.push({ kind: eEmitterKind.Jammer, power: RadarEquation.JammerEsmPower(suite.jammer, suite.emission.band_GHz, ew), bandwidth_MHz: suite.jammer.bandwidth_MHz, reactive: true, params: Emission.Transmit(suite.emission, units[eEmitterKind.Jammer]) });
  else if (drfmRepeating && ew > 0 && suite.jammer.power_kW > 0) {
    // Coherent repeater emission under active radar illumination: ESM/ARM-detectable without broadband noise jamming.
    out.push({ kind: eEmitterKind.Jammer, power: RadarEquation.EsmPowerOfEirp(ew * RadarEquation.Eirp_W(suite.jammer.power_kW, suite.jammer.gain_dBi), suite.emission.band_GHz),
      params: Emission.Transmit(suite.emission, units[eEmitterKind.Jammer]) });
  }
  const iff = SensorTuning.iff;
  if (time - ship.LastInterrogation <= iff.burst_s) {
    out.push({ kind: eEmitterKind.Iff, power: RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(iff.interrogatorPower_kW, iff.interrogatorGain_dBi), iff.interrogator[ship.identity.side].band_GHz), params: Emission.Transmit(iff.interrogator[ship.identity.side], units[eEmitterKind.Iff]) });
  }
  out.push(...ship.units.avionics.comms.Transmissions(time, units[eEmitterKind.Datalink]));
  out.push(...ship.beacon.Transmissions(time, units[eEmitterKind.Datalink]));
  if (ship.transponder.Reply(time) !== null) out.push({ kind: eEmitterKind.Transponder, power: RadarEquation.EsmPowerOfEirp(RadarEquation.Eirp_W(iff.transponderPower_kW, iff.transponderGain_dBi + iff.transponderCodeGain_dB), iff.transponder.band_GHz), params: Emission.Transmit(iff.transponder, units[eEmitterKind.Transponder]) });
  return out;
}

/**
 * Radiator heat: hotel and active-emitter loads on the fixed IR calibration.
 * This instantaneous proxy makes a wreck's radiators cold; it does not model heat storage.
 */
function radiatorHeat(ship: SpaceShip, transmissions: readonly ITransmission[]): number {
  if (ship.Destroyed) return 0;
  const active = new Set(transmissions.map((transmission) => transmission.kind));
  const drfmOn = ewEffectiveness(ship) > 0 && ship.ew.drfm.ghosts.length > 0;
  return radiatorIntensity(ship.blueprint, {
    radar: active.has(eEmitterKind.Radar), fireControl: active.has(eEmitterKind.FireControl),
    jammer: active.has(eEmitterKind.Jammer) || drfmOn, iff: active.has(eEmitterKind.Iff),
    transponder: active.has(eEmitterKind.Transponder),
  });
}

/** The receiver of a transmission nobody hears. */
const NOBODY = -1;

/** All receivers sample the same geometry and repeater motion before a beam is addressed. */
export function takeSnapshot(encounter: Encounter, time: number, bodies: readonly SpaceObject[] = largeBodies(encounter.environment), dt = 1): void {
  const ships: ISignature[] = encounter.ships.map(ship => {
    const ew = ewEffectiveness(ship);
    const radar = ship.sensors.radar;
    const radarPower = radarEffectiveness(ship);
    const { ghosts, duration_s, until } = ship.ew.drfm;
    const drfm = ew > 0 && ghosts.length ? ghosts.map(ghost => ({ ...ghost })) : null;
    return {
      id: ship.id, kind: eObjectKind.Ship, blueprintId: ship.blueprint.id, wreck: ship.loss !== null,
      broadcastRole: eBroadcastRole.Ship, ...ship.CaptureMotion(), heading: ship.helm.s.heading,
      // A ship whose reactor went up is gone: nothing of it echoes or glows.
      rcs: ship.reactorLost ? 0 : sizeFactor(ship), aspectDependent: true, ir: 0,
      throttle: ship.helm.thrust, reply: ship.transponder.Reply(time) ?? undefined,
      radar: radar.on && radarPower > 0 ? { power: RadarEquation.SearchEsmPower(radar.spec, radarPower), channel: radar.channel,
        power_W: radarPower * radar.spec.averagePower_kW * 1_000, solidAngle_sr: RadarEquation.SearchSolidAngle(radar.spec), frame_s: RadarControls.Frame_s(radar),
        band_GHz: radar.spec.emission.band_GHz } : null,
      jammer: ship.ew.jammer ? RadarEquation.JammerDensity(ewSuite(ship).jammer, ew) : 0, drfm,
      markerMotion: drfm && duration_s > 0 ? { age_s: time - (until - duration_s), duration_s, power: ew,
        eirp_W: ew * RadarEquation.Eirp_W(ewSuite(ship).jammer.power_kW, ewSuite(ship).jammer.gain_dBi) } : undefined,
    };
  });
  const objects: ISignature[] = encounter.environment.objects.map((object) => ({
    broadcastRole: object.chart ? eBroadcastRole.Nav : undefined,
    id: object.id, kind: object.kind, blueprintId: object.originProject, pos: { ...object.pos }, vel: { ...object.vel }, heading: 0, rcs: object.rcs,
    cloudRadius_km: chaffRadius(object, time),
    aspectDependent: false, ir: object.ir, irClass: object.ir > 0 ? (object.radius_km ? eSpectralClass.Body : eSpectralClass.Flare) : null, throttle: 0,
    transmissions: navTransmissions(object),
    // A navigation beacon is a weak transmitter (a tenth of a corvette's search radar on average): heard far by
    // ESM, but its echoes light passive radar only close to it.
    radar: object.channel !== undefined ? { ...beaconIllumination(), channel: object.channel } : null,
    jammer: object.jamming ? buoyDensity(object.jamming) : 0, drfm: null,
  }));
  const torpedoes: ISignature[] = encounter.torpedoes.map((torpedo) => {
    const spec = TorpedoCatalogue.ForRound(torpedo);
    // Only an active seeker transmits; semi-active and anti-radiation seekers are silent.
    const active = torpedo.mode === eGuidanceMode.Active ? spec.seeker.active : undefined;
    const illuminated = SeekerContact.IlluminatedSource(torpedo);
    return {
      id: torpedo.id, kind: eObjectKind.Torpedo, ...torpedo.CaptureMotion(), heading: 0, rcs: spec.rcs,
      // The fitted chemical signature is full thrust. A correction or a clipped last burn pays only its share.
      aspectDependent: false, ir: torpedo.Throttle * spec.ir,
      irClass: torpedo.burning ? eSpectralClass.Chemical : null, throttle: torpedo.Throttle,
      // Its sidelobes reach everyone; the target it homes on sits in its main lobe.
      transmissions: active ? [{ kind: eEmitterKind.Seeker, power: seekerEsmPower(active, false), params: Emission.Transmit(active.emission, NO_DEVIATION),
        boresight: illuminated !== null ? { receiverId: illuminated, power: seekerEsmPower(active, true) } : undefined }] : [],
      radar: active ? { ...seekerIllumination(active), channel: active.channel } : null,
      jammer: 0, drfm: null, ownerId: torpedo.ownerId,
    };
  });
  const snapshot = [...ships, ...objects, ...torpedoes];
  // Address physical beams on that same scene first so directed illumination is known before DRFM/transmissions.
  const aims: (ILockAim | undefined)[] = new Array(ships.length);
  for (let i = 0; i < ships.length; i++) {
    const ship = encounter.ships[i];
    const own = ships[i];
    const radar = ship.sensors.radar;
    const rawAim = radar.fireControlOn ? lockAim(ship, time) : undefined;
    const onTarget = ship.Cms.FireControl.Slew(own.heading, rawAim ? angleOf(sub(rawAim.pos, own.pos)) : null, dt, radar.spec.fireControl.slewRate_deg_s);
    const aim = rawAim && onTarget ? rawAim : undefined;
    aims[i] = aim;
    radar.illuminated = aim ? FireControlBeam.IlluminatedObject(radar.spec, own, snapshot, aim, bodies) : null;
    if (aim && radar.illuminated !== null) {
      own.directedRadar = { receiverId: radar.illuminated, power: RadarEquation.EsmPowerOf(radar.spec.fireControl, true, fireControlEffectiveness(ship)) };
    }
  }
  for (let i = 0; i < ships.length; i++) {
    const ship = encounter.ships[i];
    const own = ships[i];
    const aim = aims[i];
    const residual = ship.Cms.FireControl.Point(own.heading, aim ? angleOf(sub(aim.pos, own.pos)) : null, ship.Cms.effectiveness() > 0);
    const drfmRepeating = !!own.drfm?.length && isIlluminatedByRadar(own, snapshot, bodies);
    own.transmissions = transmissionsOf(ship, time, !!aim, residual, drfmRepeating);
    const plume = propulsionIntensity(ship.blueprint, ship.helm);
    const radiators = radiatorHeat(ship, own.transmissions);
    own.ir = ship.reactorLost ? 0 : plume.main + plume.rcs + radiators;
    own.irClass = Math.max(plume.main, plume.rcs) > radiators
      ? (plume.main >= plume.rcs && ship.blueprint.thruster.engine.cycle === ePropulsionCycle.Fusion ? eSpectralClass.Fusion : eSpectralClass.Ntr)
      : radiators > 0 ? eSpectralClass.Radiator : null;
  }
  encounter.SetScene(snapshot);
}

/** The field radar, ESM and identification share. A source beyond it can only be seen by its heat. */
function withinPicture(a: Vec2, b: Vec2): boolean {
  const x = a.x - b.x, y = a.y - b.y;
  return x * x + y * y <= SensorTuning.contactRange_km ** 2;
}

/** Ship receivers share one source for the co-moving returns of one discharge.
 * Seekers, guidance and the swept fuse still see two physical objects. */
function sensorSources(snapshot: readonly ISignature[], objects: readonly SpaceObject[]): readonly ISignature[] {
  if (!objects.some(object => object.reflectorId !== undefined)) return snapshot;
  const sources = new Map(snapshot.map(source => [source.id, source]));
  for (const object of objects) {
    if (object.reflectorId === undefined) continue;
    const cloud = sources.get(object.reflectorId);
    const heat = sources.get(object.id);
    if (!cloud || !heat || cloud.kind !== eObjectKind.Chaff || heat.kind !== eObjectKind.Flare) continue;
    if (heat.pos.x !== cloud.pos.x || heat.pos.y !== cloud.pos.y
      || heat.vel.x !== cloud.vel.x || heat.vel.y !== cloud.vel.y) continue;
    sources.set(cloud.id, { ...cloud, ir: heat.ir, irClass: heat.irClass });
    sources.delete(heat.id);
  }
  return Array.from(sources.values());
}

/** Each ship samples the snapshot with its own sensors and random streams, then updates its tracks. */
export function sense(encounter: Encounter, nextTime: number, time: number, dt: number,
  bodies: readonly SpaceObject[] = largeBodies(encounter.environment)): void {
  const sources = sensorSources(encounter.snapshot, encounter.environment.objects);
  const others: ISignature[] = [];
  const distantHeat: ISignature[] = [];
  const library = hullLibrary(encounter);
  // Each CMS reads the snapshot and writes only its own ship, so the order cannot matter; the
  // diagnostic reverse order checks that it does not.
  const indices = encounter.ships.map((_, index) => index);
  if (encounter.reverseSensing) indices.reverse();
  for (const index of indices) {
    const ship = encounter.ships[index];
    if (ship.Destroyed) continue;
    const own = encounter.snapshot[index];
    const bearings: number[] = [];
    others.length = 0;
    distantHeat.length = 0;
    for (const signature of sources) {
      if (signature.id === ship.id || signature.ownerId === ship.id) continue;
      if (withinPicture(own.pos, signature.pos)) others.push(signature);
      else if (signature.ir > 0) distantHeat.push(signature);
    }
    const context: ISenseContext = {
      Side: ship.identity.side, Radar: ship.sensors.radar, Contacts: ship.sensors.contacts.Records,
      Reports: Array.from(ship.units.avionics.comms.Heard.values(), report => ({ Source: report.From, Report: report })),
      Own: own, Others: others, DistantHeat: distantHeat, Environment: encounter.environment, Bodies: bodies, Library: library,
      SampleEsm: crossedInterval(encounter.timeTicks, nextTime, SensorTuning.esm.update_s, ship.id - 1),
      SampleIr: crossedInterval(encounter.timeTicks, nextTime, SensorTuning.ir.update_s, ship.id - 1),
      Reserved: ship.Reservations(),
      SearchEffectiveness: radarEffectiveness(ship), FireControlEffectiveness: fireControlEffectiveness(ship),
      CmsEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Cms), EsmEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Esm),
      IrstEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Irst), PclEffectiveness: sensorEffectiveness(ship, eSensorUnitKey.Pcl),
      EsmScale: esmReceiveScale(ship),
      Random: purpose => streamFor(encounter, ship.id, purpose),
      AimLock: track => lockAim(ship, time, track) ?? null,
      HoldsFireControl: track => fireControlTrack(ship, track, time) !== undefined,
      Registration: source => {
        const subject = encounter.FindShip(source);
        return subject && !subject.Destroyed ? iffReply(subject.identity) : undefined;
      },
      Interrogate: track => {
        // The interrogation and any reply are bursts on the air: every ESM in range hears them. The
        // secure challenge goes out on the comms terminal's net.
        ship.InterrogateAt(time);
        ship.units.avionics.comms.Burst(time);
        return iffAnswer(encounter, ship, track, time, bearings);
      },
      CallContacts: () => callContacts(encounter.combatReports, ship, own.pos, time),
    };
    const transfer = ship.Sense(context, time, dt);
    // Only a transfer during sensing can carry a semi-active round to a new lifetime.
    if (transfer) for (const torpedo of encounter.torpedoes) torpedo.FollowEcho(ship.id, transfer);
  }
}

/** The projection lasts one pass. Its announcement history lives with the owner. */
function callContacts(reports: BridgeReports, ship: SpaceShip, origin: Vec2, time: number): void {
  const picture = ship.sensors.contacts;
  for (const track of picture.BridgeRecords) {
    picture.CallsFor(track).Update(track, ship.identity.side, origin, time, reports, ship.id);
  }
}

/** Each dwell starts from the echo the beam rides, which may no longer be that of the contact under the LOCK. */
export function lockAim(ship: SpaceShip, time: number, number = ship.units.avionics.fireControl.EchoTrack): ILockAim | undefined {
  const track = fireControlTrack(ship, number, time);
  if (!track) return undefined;
  const pos = ContactQueries.Position(track, time)!;
  const uncertainty = ContactQueries.ErrorAt(track, time, track.uncertainty);
  if (track.datum) return { pos, uncertainty, along: uncertainty, across: uncertainty };
  // The Doppler gate uses the projection along the ray. A transverse rate can still be unknown.
  const variance = track.radialVariance ?? track.velocityVariance;
  if (!Number.isFinite(variance)) return { pos, uncertainty, along: track.rangeError };
  const own = ship.helm.s;
  return { pos, uncertainty, along: track.rangeError,
    radial: Signature.RadialVelocity(own, { pos, vel: ContactQueries.Velocity(track) }),
    radialSigma: Math.sqrt(variance) };
}
