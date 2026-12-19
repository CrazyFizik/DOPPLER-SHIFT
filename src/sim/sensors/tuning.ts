import { eSide } from '../ship/enums';
import { eSpectralClass, eTrackSource } from './enums';
import { TransmitterPower } from './TransmitterPower';

// Shared sensor parameters. Durations are in simulation seconds at every display rate.
// Equipment-specific capacity and sensitivity belong to the installed catalogue model.

/** The wide-field IRST's square pixel, degrees (see ir.resolution_deg). */
const IR_PIXEL_deg = 6;
/** The star-field calibration of the IRST's reach was made for a 1° pixel (see ir.rangeRef_km). */
const IR_CALIBRATION_PIXEL_deg = 1;
/** A chaff cloud's dispersal time, s (see chaff). */
const CHAFF_DISPERSAL_s = 3_600;

/** IFF interrogator and transponder peak power, kW: space ranges need megawatt pulses. */
const IFF_PEAK_kW = 10_000;
/** IFF transmitter efficiency, as every other transmitter's (data: radars, fire control, EW). */
const IFF_EFFICIENCY = 0.2;
/** IFF hotel loads while a burst is on, kW: the interrogator's decoder and the transponder's receiver. */
const INTERROGATOR_HOTEL_kW = 30;
const TRANSPONDER_HOTEL_kW = 10;

/** An IFF mode: its pulse pattern, and the draw it derives from the peak power, duty, efficiency and hotel load. */
function iffMode(band_GHz: number, prf_kHz: number, pulse_us: number, hotel_kW: number)
{
  return { band_GHz, prf_kHz, pulse_us,
    draw_MW: TransmitterPower.Draw_MW(TransmitterPower.Average_kW(IFF_PEAK_kW, prf_kHz, pulse_us), IFF_EFFICIENCY, hotel_kW) };
}

// Shared upper bound for the local picture. Individual sets can have shorter ranges.
const CONTACT_RANGE_KM = 90_000;
export const SENSOR_TUNING = {
  contactRange_km: CONTACT_RANGE_KM,
  radar: {
    /**
     * Calibration of the radar equation (radarEquation.ts): every radar, fire-control and passive
     * SNR is multiplied by it. 1 is the physical value; k× moves every detection range by k^(1/4).
     */
    calibration: 1,
    /**
     * Frame time of the electronically scanned array: every direction gets one dwell per frame;
     * there is no rotating antenna, only the time to search the whole sky. The search radar
     * equation ties it to range: SNR ∝ P·T_frame·σ / (Ω·R⁴), so a frame k times longer sees
     * k^(1/4) farther. Beacons and seekers frame at this rate.
     */
    scan_s: 60,
    /** Default false-alarm probability per resolution cell (threshold). */
    pfa: 1e-4,
    /** Resolution cells processed per frame. */
    cells: 2000,
    /** Instrumented range: false plots fall anywhere inside it. The NAV plot shows no farther. */
    maxRange_km: 60_000,
    /**
     * The radar's own display keeps its raw plots as echo trails this long (ARPA trails): ten
     * frames. It needs no CMS: with the tracker down the echoes still show.
     */
    afterglow_s: 600,
    /**
     * A struck contact silent and cold this long (no ESM and no IR on it since the hit) is MIA:
     * ten minutes, long enough for a damaged ship that still lives to burn or transmit again.
     */
    mia_s: 600,
    /** Margin of a display beyond its radar's range. */
    displayMargin: 0.1,
    /** Channels A–D. (Each set's resolution and accuracy are in its blueprint, radarBlueprints.ts.) */
    channels: 4,
    /** A radar on our channel inside this range throws 4–16 false plots per frame along its bearing. */
    interferenceRange_km: CONTACT_RANGE_KM,
    interferencePlots: [4, 16] as const,
  },
  passive: {
    /**
     * Passive coherent location (PCL, also passive bistatic radar): echoes of other ships' radar
     * pulses. Weaker and coarser than our own radar: the receiver must reconstruct each pulse it
     * did not send, through a wide-beam antenna, and only knows the illuminator's direction.
     */
    /**
     * The passive receiver (radarEquation.ts, bistatic): its aperture, noise and losses, and the
     * processing loss of reconstructing a pulse it did not send (SNR × bistaticLoss).
     */
    aperture_m2: 6,
    noiseTemperature_K: 150,
    losses_dB: 6,
    bistaticLoss: 0.025,
    /** Range-sum error of a bistatic plot, km, at SNR 1. */
    rangeResolution_km: 300,
    /** No passive delay (path difference) is measured better than this, km, however strong the echo. */
    accuracy_km: 100,
    /**
     * The wide-beam receiving array's width, m: a tall fan, 0.5 × 12 m. Its beam on an echo,
     * 0.886 λ/D at the illuminator's carrier, sets the bearing error at SNR 1: about 3° in X band,
     * 5° in C band and 23° in L band.
     */
    arrayWidth_m: 0.5,
    /** No passive bearing is better than this, degrees. */
    bearingAccuracy_deg: 0.5,
    /** Doppler of a bistatic echo, km/s at SNR 1: the illuminator's motion blurs it. */
    velocityResolution_kms: 0.15,
    /** Refinement quality of a passive plot (radar blueprints): a tenth of the corvette's. */
    refinement: 0.0016,
    /**
     * The receiver integrates an illuminator's pulse train this long before it can place an echo:
     * at most one plot per target per illuminator per this time, however fast the illuminator scans.
     */
    integration_s: 60,
  },
  esm: {
    /**
     * The unit of ESM power (LinkMargin.Esm): an emitter of ESM power 1 is heard out to this
     * range, R_esm ∝ √power. radarEquation.esmPowerOfEirp normalizes received power by the
     * effective receiver threshold at this distance; rangeRef is a normalization unit, not a cap.
     */
    rangeRef_km: 90_000,
    /**
     * Fixed normalization threshold, dBm: emitter powers and isolated receiver fixtures use
     * this reference. Installed ESM and ARM receivers apply their own catalogue threshold.
     * One-way intercept range and two-way radar detection range have different link budgets;
     * there is no universal factor of two between them.
     */
    // Reference intercept threshold. Illustrative budget: -174 dBm/Hz + 1 MHz +
    // 10 dB noise figure + 14 dB detection margin = -90 dBm; not a DANL rating.
    // This model also uses signal/threshold for measurement precision, and caps range below.
    referenceSensitivity_dBm: -90,
    /**
     * The detection margin inside that budget, dB: the receiver reports a line once its power clears
     * the noise in its channel by this much. Noise (a Rayleigh envelope, exponential in power)
     * crosses it with Pfa = exp(−10^(margin/10)) per channel and bearing cell on each look.
     */
    detectionMargin_dB: 14,
    /**
     * One channel's bandwidth, MHz: the 1 MHz of the threshold budget above. A noise jammer wider
     * than it puts only this share of its noise into the channel (LinkMargin.EsmJamToNoise).
     */
    channelBandwidth_MHz: 1,
    /**
     * Isolation between the ship's own noise jammer and its ESM antennas, dB: the share of the
     * jammer's radiated power that reaches its own receiver. Shipboard installations reach some
     * 60–90 dB without blanking; even then a working jammer deafens its own ESM across its band
     * (LinkMargin.EsmSelfJamToNoise). A fitting knob.
     */
    selfIsolation_dB: 80,
    /**
     * The receiver's instrumented limit, km: nothing farther is reported, however loud.
     * This bounds the sector picture independently of the physical sensitivity calculation.
     */
    maxRange_km: 60_000,
    /** The wide-open ESM antenna's gain, dBi. */
    receiverGain_dBi: 0,
    /** A search radar's sidelobes toward a listener, dB below its main lobe: what ESM hears it by. */
    sidelobe_dB: -30,
    /**
     * The carrier Doppler gives the emitter's radial speed only roughly: its exact frequency is not
     * known, only its type's nominal one. One-sigma error, km/s.
     */
    radialSigma_kms: 0.5,
    update_s: 1,
    /**
     * Parameter measurement: one intercept measures carrier, PRF
     * and pulse width with a relative error √(paramFloor² + paramSigma²/SNR): thermal noise, and
     * the receiver's own scatter on every intercept however strong (the jitter of its time and
     * frequency measurement over one dwell). The CMS averages its intercepts; `maxWeight` (Σ 1/σ²)
     * caps the estimate at the receiver's accuracy, 1/√maxWeight = 0.05 %. A model's nominal
     * values lie 10 % or more apart: one intercept names the model, as a warning receiver does.
     * A unit's own deviation (`fingerprint`, 0.2–0.4 %) needs some 10⁵–10⁶ of weight: a quarter
     * of an hour or more of steady dwell.
     */
    paramSigma: 0.05,
    paramFloor: 0.04,
    maxWeight: 4e6,
    /** Each installed unit deviates from its model's nominal parameters by this one-sigma tolerance (relative). */
    fingerprint: { carrier: 0.0005, prf: 0.002, pulse: 0.004 },
    /** A set's channels 1–4 step its carrier by this much, GHz. */
    channelSpacing_GHz: 0.2,
    /**
     * Gates for joining an intercept to a track: the bearing, χ² with one degree of freedom,
     * and the parameters against the track's emitter of that kind, χ² with two, both 99.9 %. ESM
     * samples every second: at 99 % one intercept in a hundred would fall outside its own track's
     * gate and start a stray bearing every 100 s.
     */
    bearingGate: 10.8,
    paramGate: 13.8,
    /**
     * A deliberate emitter's carrier against the track's average of it, χ² with one degree of
     * freedom at 99.9 %: outside it the emitter changed channel, and the average restarts.
     */
    carrierGate: 10.8,
    /** An emitter the CMS has not heard for this long is forgotten from the track's list, s. */
    emitterMemory_s: 1_800,
  },
  /**
   * Both an IFF interrogation and its reply are bursts heard by
   * every ESM in range. Each navy's interrogator uses its own mode (pulse pattern); transponders
   * reply on a common one. A burst stays on the air for `burst_s`, long enough for a 1 s ESM sample.
   */
  iff: {
    /**
     * The interrogator's peak power, kW, and its broad sector antenna's gain, dBi; the transponder's,
     * omnidirectional. Space ranges need megawatt pulses; at a duty of about 10⁻⁴ they average a
     * few kW. The interrogator is heard to about 33,000 km, a reply to about 16,000 km.
     */
    interrogatorPower_kW: IFF_PEAK_kW,
    interrogatorGain_dBi: 6,
    transponderPower_kW: IFF_PEAK_kW,
    transponderGain_dBi: 0,
    burst_s: 2,
    interrogator: {
      [eSide.Blue]: iffMode(1.03, 0.5, 0.8, INTERROGATOR_HOTEL_kW),
      [eSide.Red]: iffMode(1.03, 0.45, 1.0, INTERROGATOR_HOTEL_kW),
      [eSide.Neutral]: iffMode(1.03, 0.4, 0.6, INTERROGATOR_HOTEL_kW),
    },
    transponder: iffMode(1.09, 0.3, 0.45, TRANSPONDER_HOTEL_kW),
  },
  /**
   * The CMS sums project probabilities for each answer. Show a tentative claim at
   * 'show' and confirm it at 'firm'. Each project takes one equal share of the vessel prior.
   */
  classifier: {
    /**
     * Course is known, and an ACQ contact becomes TRK, once the velocity's one-sigma error is under
     * this share of the estimated speed.
     */
    course: 0.5,
    show: 0.7,
    firm: 0.9,
    /** Time constant for distinguishing a decoy by its evolving profile or spectrum, in good observation seconds. */
    decoy_s: 60,
    /** Review unchanged passive channels at most this often in game seconds. New features and fixes are immediate. */
    refresh_s: 10,
    prior: { vessel: 0.45, ordnance: 0.1, chaff: 0.07, flare: 0.03, rock: 0.1, debris: 0.1, noise: 0.15 },
    /** One design's cross-section spread on a log scale besides its aspect: its load and fittings. */
    rcsSpread: 0.25,
    /** A decoy near the end of its life keeps this share of its strength (chaff's cross-section, a flare's heat); a coasting motor's casing this share of its heat. */
    faded: 0.1,
    /** The bounds of the noise hypothesis in square metres. */
    flatRcs: { lo: 0.05, hi: 1e4 },
    /** The smoothed radiant intensity's error, log scale. */
    irSigma: 0.5,
    /** A design shows at most its drive's acceleration with empty tanks, times this (the estimate's error). */
    accelMargin: 1.25,
    epsilon: { ir: 0.02, esm: 0.01 },
    /**
     * Leakage spectrum matching (SpectrumMatch): a unit's level deviates from its model's by this
     * one-sigma tolerance, dB; measurement adds 4.34/√SNR.
     */
    spectrum: { unit_dB: 1 },
    /**
     * An exclusive operator requires this likelihood advantage over every alternative,
     * including public designs, decoys and natural objects (natural log).
     */
    enemyOnly: Math.log(50),
    /** A launch warning marks the fire control heard within this angle of its bearing as the attacker, rad. */
    hostileActBearing_rad: 0.05,
    /** How likely a hull of a known design is missing from the library. */
    hullUnlisted: 0.2,
  },
  ir: {
    /** Shipboard IRST processing stops here for every telescope band, including bright sources. */
    maxRange_km: CONTACT_RANGE_KM,
    /** Fixed calibration: the historical 3.5 MN, 35 km/s drive's F·Ve/2. Never follows a blueprint edit. */
    referenceJetPower_MW: 61_250,
    /**
     * A full reference plume (I = 1) gives SNR 1 at this range; SNR falls as I·(rangeRef/R)².
     * Calibrated on the noise of the stars in a 1° pixel, about 60 Jy against the Milky Way (confusion noise from the IRAS 12 µm source counts),
     * which pulls a full plume out at SNR 5 in a 1 s stare at 43,000 km. The noise averages down
     * as √t. The default integration gains √10, giving an unverified estimate of
     * SNR 5 at 43,000·10^¼ ≈ 76,500 km and SNR 1 at 76,500·√5 ≈ 171,000 km for that pixel.
     * Confusion noise is the root of the star count, so it grows with the pixel's width: the
     * warner's 6° pixel holds 36 times the stars, 6 times the noise, and reaches √6 less far,
     * SNR 1 at about 69,800 km (SNR 5 at 31,200 km).
     */
    rangeRef_km: 171_000 / Math.sqrt(IR_PIXEL_deg / IR_CALIBRATION_PIXEL_deg),
    /**
     * A spot is reported when its averaged signal clears 5σ of the star-field noise, the threshold
     * of the calibration above: Pd = Φ(SNR − 5), Pd 50 % for a full plume at 31,200 km. Nothing
     * fainter ever makes a plot: at SNR 0 a cell crosses it once in 3.5 million looks (Φ(−5)), and
     * a star is in the catalogue, not a contact.
     */
    detectionSnr: 5,
    /**
     * The IRST stares at the whole sky and averages each spot's frames with this time constant
     * (an exponential moving average, weight 1 − e^(−1/5) = 0.18 per 1 s look). Its noise falls
     * to √((1 − ρ)/(1 + ρ)) = 1/√10 of one frame's, the gain of a 10 s frame, while a bearing
     * still comes every second; the frame noise and the centroid's error wander over seconds.
     */
    integration_s: 5,
    /**
     * A wide-field warner, as infrared missile warners are: staring heads whose pixels are this
     * wide in bearing. Heat sources in one cell are one spot on the array: their intensity adds,
     * the plot sits at the intensity-weighted centre and carries the brightest source's identity,
     * as merged radar echoes do.
     */
    resolution_deg: IR_PIXEL_deg,
    /**
     * The optics blur a point plume over this many pixels so that its centroid can be measured:
     * the centroid's error is the spot's width over the SNR (passive.irBearingSigma_rad). SNR
     * falls as 1/R², so the bearing coarsens as R² out to the detection threshold.
     */
    blurPixels: 2,
    /** Sub-pixel calibration: no centroid is better than this fraction of a pixel. */
    subpixelFloor: 0.1,
    update_s: 1,
    /** Lifetime of infrared evidence and smoothing time of the measured intensity. */
    smoothing_s: 300,
    /**
     * Radiator heat: every MW the ship's equipment draws ends up in
     * its radiators, as bright as this fraction of the fixed reference plume. A transmitter's
     * draw is derived from its output, efficiency and hotel load (TransmitterPower.Draw_MW).
     * The power plant's own conversion loss is folded into this coefficient: the plants have no
     * efficiency of their own yet. The hotel load (life
     * support, computers, the reactor's idle) is `hotelShare` of the power plant's rating.
     */
    radiator_perMW: 2e-4,
    hotelShare: 0.3,
    /**
     * The band the signatures above are calibrated in, µm: a receiver with another band sees each
     * source by its colour temperature (InfraredBand.Response). The fitted IRST works in it.
     */
    referenceBand_um: { Low_um: 3, High_um: 5 },
    /**
     * Each spectral class's colour temperature, K, for the share of its power a band collects. A
     * ship's signature carries its dominant class only, so its plume and radiators share one.
     * Hydrogen and chemical exhausts run near 3,000 K; a magnesium flare near 2,000 K; a hot fusion
     * plasma sits on its Rayleigh–Jeans tail in the infrared, so any very high temperature reads the same.
     */
    colorTemperature_K: {
      [eSpectralClass.Ntr]: 2_800, [eSpectralClass.Fusion]: 20_000, [eSpectralClass.Chemical]: 3_000,
      [eSpectralClass.Flare]: 2_000, [eSpectralClass.Radiator]: 500, [eSpectralClass.Body]: 165,
    } as Record<eSpectralClass, number>,
    /**
     * A natural body radiates as a grey body, P = 4πR² ε σ T⁴, at the Body colour temperature: the
     * equilibrium of a dark rock in a main belt, 278 K / √(2.8 AU) ≈ 165 K. The emissivity is a rock's.
     * Nearer its star a field runs warmer, and the short bands see it far brighter.
     */
    bodyEmissivity: 0.9,
    /**
     * The calibrated spectral class (a nuclear/fusion drive, a chemical motor, a flare, a cool
     * radiator) is read right with probability 1 − exp(−SNR/spectralSnr). 63 keeps the ranges it
     * was read at before 06.12, when it was 4 on a 1 s look's SNR (the averaged SNR is 5·√10 that).
     */
    spectralSnr: 63,
  },
  jamming: {
    /**
     * Jamming is physical (radarEquation.jamToNoise): a jammer's noise density P·G/B collected
     * over the victim's aperture. A ship screening itself is seen only inside the burn-through range
     * R_bt ≈ R_det² / R_j, R_j where its J/N is 1: the corvette jammer (2 kW, 20 dBi over 100 MHz)
     * against the corvette set gives R_j ≈ 340,000 km, so Burevestnik (11,900 km unjammed on a 60 s
     * frame) burns through at about 420 km, 3.5 % of the detection range.
     */
    /** Outside the victim's main lobe the jamming is this much weaker (its receiving sidelobes). */
    sidelobe: 0.01,
    /** Range cells along one beam: noise plots of a jamming strobe fall in these. */
    cellsPerBeam: 11,
  },
  drfm: {
    /** How a DRFM's false targets spread in range and radial speed. (How many, and for
     * how long, is the EW suite's: ewBlueprints.ts.) */
    rangeSpread_km: 800,
    radialSpread_kms: 0.6,
  },
  /**
   * The dispenser is sized to the hull's broadside RCS. A fresh kit can outshine the same hull
   * end-on (one third of broadside). A turn after release changes only the ship's aspect.
   * RadarSim's bloom-and-dispersal envelope models dipoles spreading over more resolution cells.
   * Remove the cloud when its return fades to a tenth of the original peak.
   */
  chaff: { minRcsShare: 0.5, maxRcsShare: 0.75, bloom_s: 1, dispersal_s: CHAFF_DISPERSAL_s, life_s: Math.round(CHAFF_DISPERSAL_s * Math.LN10) },
  /** The companion flare fades linearly from release. Its heat can attract ARM's IR receiver. */
  flare: { ir: 0.6, life_s: 900 },
  /** Chaff and flare drift together in a random direction. A late diversion can still leave the
   * hull inside the fragment field at this speed (6 km of separation per minute of coasting). */
  decoyEject_kms: 0.1,
  /**
   * Chaff as a cloud of dipoles: its radius grows at `bloom_kms` up to `maxRadius_km` around the
   * kit's core, which drifts at the eject speed. A seeker measures its miss to the cloud's edge.
   * Fuse: a round that passes within the fuse distance (5 km) of the core always bursts. One that
   * crosses the cloud farther out rolls each tick: the chance a dipole trips its fuse on a path of
   * L km is 1 − exp(−fuseDensity·L / (π·r²)), r the radius (dense young clouds trip it often,
   * thin old ones rarely), scaled down as the kit fades. A whole crossing of a fresh cloud 7 km
   * off the core of a 10 km cloud bursts about 63 % of the time, 10 km off a 20 km cloud 45 %.
   * Growth 0.03 km/s: 10 km about 5.5 minutes after the drop, the 20 km cap at 11.
   */
  chaffCloud: { on: true, bloom_kms: 0.03, maxRadius_km: 20, fuseDensity: 22 },
  /**
   * A navigation beacon's transmitter: peak power, kW, and its fan beam's gain in the plane, dBi.
   * At its 10⁻³ duty it averages 10 kW; ESM hears it to about 8,400 km.
   */
  beacon: { peakPower_kW: 10_000, gain_dBi: 13 },
  /** A jammer buoy's noise transmitter, omnidirectional (radarEquation.NoiseJammer). */
  buoyJammer: { power_kW: 120, gain_dBi: 0, bandwidth_MHz: 100 },
  /** What navigation beacons and jammer buoys transmit: the charted pattern of each. */
  beaconEmission: { band_GHz: 9.0, prf_kHz: 0.2, pulse_us: 5, draw_MW: 0 },
  buoyEmission: { band_GHz: 9.5, prf_kHz: 0, pulse_us: 0, draw_MW: 0 },
  /**
   * Radar cross-section. A hull in profile returns its silhouette, length × diameter ×
   * `shapeFactor`, m², times its skin's reflectivity: warships wear radar-absorbent `coating`,
   * merchants and auxiliaries built to commercial standards are bare (`bare`). By aspect: nose 1×,
   * beam 3×.
   */
  rcs: { nose: 1, beam: 3, shapeFactor: 1, coating: 0.5, bare: 1 },
  /** Stern cone closed to ESM and infrared by our own plume while the drive burns. */
  baffle_deg: 30,
  tracker: {
    /** Consecutive visits to acquire a radar hold or break it. */
    radarVisits: 3,
    /** After learning a course, tolerate a wider velocity error before falling back to a fix. */
    courseReleaseRatio: 1.5,
    /** How long a source counts as recent for the contact, display and source-specific association. */
    sourceRecent_s: { [eTrackSource.Radar]: 120, [eTrackSource.Passive]: 120, [eTrackSource.Esm]: 180, [eTrackSource.Infrared]: 300 },
    /**
     * Contact existence evidence. InitialEvidence uses the prior density of new sources.
     * Contact derives confirmation and drop bounds from the two risks. The score cap limits
     * how much support a long series of detections can accumulate.
     */
    score: { newTargets_km2: 1e-9, falseRisk: 1e-6, missRisk: 0.1, max: 30 },
    /**
     * The new contact core's existence test. `hypothesisPd`: the Pd a sighting expects of its source
     * at least, the design point the sets' ranges are specified at (Pd 50 %, R50). It lets a noise
     * plot, whose truth Pd is the false-alarm chance, fail its own test.
     */
    existence: { hypothesisPd: 0.5 },
    /**
     * The CMS's publication time constant, s: every published error (ERR, the ellipse, the bearing
     * width) follows the filter through a first-order lag in logarithmic units. 60 s is one real
     * second at ×60, the pace below which a changing number reads as jitter.
     */
    publishTau_s: 60,
    /**
     * Singer's manoeuvre correlation time, s (Singer 1970): how long a burn the looks have shown keeps
     * feeding the new core's process noise as it decays. A gameplay knob: longer keeps a contact's
     * error wide after it stops burning; 300 s is five real seconds at ×60.
     */
    manoeuvreTau_s: 300,
    /**
     * The new core's resolution backlash: a merged pair splits only once a channel that sees both sets
     * them this many of their own resolution thresholds apart, so a pair near its threshold does not
     * flicker between one contact and two. A gameplay knob.
     */
    splitFactor: 1.5,
    /** Per-plot smoothing of echo statistics, also used to bound the classifier's effective sample count. */
    snrSmoothing: 0.3,
    /** Squared position gate, chi-squared with two degrees of freedom at 99.9 percent. */
    gatePosition: 13.8,
    /** Absolute velocity uncertainty floor for course recognition alongside classifier.course. */
    courseKnownFloor_kms: 0.05,
    /** Maximum range age for negative infrared evidence. */
    coast_s: 180,
    /** Initial velocity uncertainty per axis before measured motion can constrain it. */
    initialVelocitySigma_kms: 2,
    /**
     * ErrorProcess.Refine uses the gap since the last effective correction, bounded by
     * biasGapCap_s and scaled by biasLook_s. At biasSnrHalf the strength weight is one half.
     * The initial offset and accuracy come from the observation.
     */
    biasLook_s: 60,
    biasGapCap_s: 600,
    biasSnrHalf: 10,
    /** Maximum age of a ranged contact before LOST. */
    lost_s: 3_600,
    /** Extra time to retain a history beyond the ranged contact age limit, independent of damage reports. */
    retention_s: 600,
    /** Maximum age of a bearing-only contact before LOST. Directional uncertainty can end it earlier. */
    bearingLost_s: 600,
    /** Maximum wait for another observation of a tentative contact with insufficient evidence. */
    tentative_s: 180,
    /** Nominal unobserved speed scale, km/s; measured motion and its uncertainty expand it, with no global speed cap. */
    unobservedSpeedSigma_kms: 5,
  },
} as const;
