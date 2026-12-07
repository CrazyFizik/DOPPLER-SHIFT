import { eSide } from '../ship/enums';
import { eBearingFilter, eBearingSensor, eBearingTracking, eTrackSource } from './enums';

// Sensor tuning: the starting values of docs/sensors/sensor-model.md §9 and §11, in one plain
// object. Every time is in game seconds: the default warp is ×60, so one real second is a game
// minute, and every time below is chosen so the plot changes smoothly at ×60, not only at ×1.

export const SENSOR_TUNING = {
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
     * k^(1/4) farther (§11). Beacons and seekers frame at this rate.
     */
    scan_s: 60,
    /** Default false-alarm probability per resolution cell (threshold, §3.2). */
    pfa: 1e-4,
    /** Resolution cells processed per frame. */
    cells: 2000,
    /** Instrumented range: false plots fall anywhere inside it. The NAV plot shows no farther. */
    maxRange_km: 60_000,
    /**
     * The radar's own display keeps its raw plots as echo trails this long (§8, ARPA trails): ten
     * frames. It needs no CMS: with the tracker down the echoes still show.
     */
    afterglow_s: 600,
    /**
     * A struck contact silent and cold this long (no ESM and no IR on it since the hit) is MIA:
     * ten minutes, long enough for a damaged ship that still lives to burn or transmit again.
     */
    mia_s: 600,
    /** Speed of light, km/s: a pulse's round trip to range R takes 2R/c. */
    lightSpeed_kms: 299_792.458,
    /** Margin of a display beyond its radar's range. */
    displayMargin: 0.1,
    /** Channels A–D (§3.5). (Each set's resolution and accuracy are in its blueprint, radarBlueprints.ts.) */
    channels: 4,
    /** A radar on our channel inside this range throws 4–16 false plots per frame along its bearing. */
    interferenceRange_km: 90_000,
    interferencePlots: [4, 16] as const,
    /** MTI notch: plots within this radial speed of the clutter are rejected (§3.4). */
    notch_kms: 0.15,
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
    /** The wide-beam receiver's beam, degrees: its bearing error at SNR 1 (§3.3). */
    beamWidth_deg: 6,
    /** No passive bearing is better than this, degrees. */
    bearingAccuracy_deg: 0.5,
    /** Doppler of a bistatic echo, km/s at SNR 1: the illuminator's motion blurs it. */
    velocityResolution_kms: 0.15,
    /** Refinement quality of a passive plot (radar blueprints, §7.2.1): a tenth of the corvette's. */
    refinement: 0.0016,
    /**
     * The receiver integrates an illuminator's pulse train this long before it can place an echo:
     * at most one plot per target per illuminator per this time, however fast the illuminator scans.
     */
    integration_s: 60,
    /**
     * A track fed only by passive plots is shown smoothed: its symbol glides toward the filter's
     * estimate with this time constant instead of jumping at each sparse, coarse plot (§4.1).
     * Smooth, but it lags; weapons and LOCK use the filter's estimate.
     */
    displaySmoothing_s: 40,
  },
  esm: {
    /**
     * The unit of ESM power (signature.esmSnr): an emitter of ESM power 1 is heard out to this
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
     * The receiver's instrumented limit, km: nothing farther is reported, however loud.
     * This bounds the sector picture independently of the physical sensitivity calculation.
     */
    maxRange_km: 60_000,
    /** The wide-open ESM antenna's gain, dBi. */
    receiverGain_dBi: 0,
    /** A search radar's sidelobes toward a listener, dB below its main lobe: what ESM hears it by. */
    sidelobe_dB: -30,
    /** Bearing error at SNR 1, σ = 2°/√SNR (§4), never better than `bearingFloor_deg`. */
    bearingSigma_deg: 2,
    bearingFloor_deg: 0.2,
    /**
     * The carrier Doppler gives the emitter's radial speed only roughly: its exact frequency is not
     * known, only its type's nominal one. One-sigma error, km/s.
     */
    radialSigma_kms: 0.5,
    update_s: 1,
    /**
     * A bearing correcting a ranged track's position (PSV) pulls no faster than this time constant
     * (§11). Bearing-only tracks use the bearing-rate filter instead (`tracker.bearingAccelDensity`).
     */
    smoothing_s: 180,
    /**
     * Parameter measurement (contact-picture study §5.2.1): one intercept measures carrier, PRF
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
     * Gates for joining an intercept to a track (§5.3): the bearing, χ² with one degree of freedom,
     * and the parameters against the track's emitter of that kind, χ² with two, both 99.9 %. ESM
     * samples every second: at 99 % one intercept in a hundred would fall outside its own track's
     * gate and start a stray bearing every 100 s.
     */
    bearingGate: 10.8,
    paramGate: 13.8,
    /** An emitter the CMS has not heard for this long is forgotten from the track's list, s. */
    emitterMemory_s: 1_800,
  },
  /**
   * IFF is an emission too (owner, 4 December): an interrogation and its reply are bursts heard by
   * every ESM in range. Each navy's interrogator uses its own mode (pulse pattern); transponders
   * reply on a common one. A burst stays on the air for `burst_s`, long enough for a 1 s ESM sample.
   */
  iff: {
    /**
     * The interrogator's peak power, kW, and its broad sector antenna's gain, dBi; the transponder's,
     * omnidirectional. Space ranges need megawatt pulses; at a duty of about 10⁻⁴ they average a
     * few kW. The interrogator is heard to about 33,000 km, a reply to about 16,000 km.
     */
    interrogatorPower_kW: 10_000,
    interrogatorGain_dBi: 6,
    transponderPower_kW: 10_000,
    transponderGain_dBi: 0,
    burst_s: 2,
    interrogator: {
      [eSide.Blue]: { band_GHz: 1.03, prf_kHz: 0.5, pulse_us: 0.8, draw_MW: 0.05 },
      [eSide.Red]: { band_GHz: 1.03, prf_kHz: 0.45, pulse_us: 1.0, draw_MW: 0.05 },
      [eSide.Neutral]: { band_GHz: 1.03, prf_kHz: 0.4, pulse_us: 0.6, draw_MW: 0.05 },
    },
    transponder: { band_GHz: 1.09, prf_kHz: 0.3, pulse_us: 0.45, draw_MW: 0.02 },
  },
  /**
   * The evidence classifier (contact-picture study §5.6, classifier.ts). A rung of the ladder
   * (category → rank → class and navy → hull) shows once its posterior passes `show`, marked "?"
   * until `firm`. `prior`: what a confirmed track is before any evidence, by category (a vessel's
   * share split evenly over the three navies, then over each navy's designs). Every feature is a
   * mixture with an outlier share ε, so one feature never rules a hypothesis out alone.
   */
  classifier: {
    show: 0.7,
    firm: 0.9,
    /** Firm class/navy estimates refresh at this cadence; changed IFF and hostile acts bypass it, s. */
    refresh_s: 10,
    prior: { vessel: 0.45, ordnance: 0.1, chaff: 0.07, flare: 0.03, rock: 0.1, debris: 0.1, noise: 0.15 },
    /** One design's cross-section spread on a log scale besides its aspect: its load and fittings. */
    rcsSpread: 0.25,
    /** A decoy near the end of its life keeps this share of its strength (chaff's cross-section, a flare's heat); a coasting motor's casing this share of its heat. */
    faded: 0.1,
    /** A rock's cross-section, m², spread evenly on a log scale (the sandbox's fields). */
    rock: { rcsMin: 50, rcsMax: 1_000 },
    /** The outlier's spread of cross-sections (m²) and IR radiant intensities, log scale. */
    flatRcs: { lo: 0.05, hi: 1e4 },
    /** Includes the current strongest nuclear plume (~5.2 reference jets) and measurement scatter. */
    flatIr: { lo: 1e-6, hi: 10 },
    /** The smoothed radiant intensity's error, log scale. */
    irSigma: 0.5,
    /** A design shows at most its drive's acceleration with empty tanks, times this (the estimate's error). */
    accelMargin: 1.25,
    epsilon: { rcs: 0.02, accel: 0.02, ir: 0.02, esm: 0.01, iff: 0.01, secureIff: 1e-4 },
    /**
     * HOSTILE by evidence needs the best enemy design to explain the features this much better
     * than any friendly or neutral design, ln (ln 50: about one feature only the enemy shows).
     */
    enemyOnly: Math.log(50),
    /** A launch warning marks the fire control heard within this angle of its bearing as the attacker, rad. */
    hostileActBearing_rad: 0.05,
    /** How likely one of our own ships stays silent to our interrogation (its secure IFF damaged). */
    friendSilent: 0.05,
    /** How likely a hull of a known design is missing from the library. */
    hullUnlisted: 0.2,
  },
  ir: {
    /** Fixed calibration: the historical 3.5 MN, 35 km/s drive's F·Ve/2. Never follows a blueprint edit. */
    referenceJetPower_MW: 61_250,
    /**
     * A full reference plume (I = 1) gives SNR 1 at this range; SNR falls as I·(rangeRef/R)².
     * Where it comes from (sensor-model §5.1): the wide-field IRST's noise is the stars in its 1°
     * cell, about 60 Jy against the Milky Way (confusion noise from the IRAS 12 µm source counts),
     * which pulls a full plume out at SNR 5 in a 1 s stare at 43,000 km. The noise averages down
     * as √t: the `integration_s` average gains √10, as the 10 s IR look of 30.11–05.12 did (an
     * agent chose that look on 30.11; on 05.12 the owner named the 43,000 km in 1 s as the reference,
     * 76,000 km also acceptable, assuming a 10 s frame). UNVERIFIED: sensor-model §5.1,
     * so SNR 5 at 43,000·10^¼ ≈ 76,500 km and SNR 1 at 76,500·√5 ≈ 171,000 km.
     */
    rangeRef_km: 171_000,
    /**
     * A spot is reported when its averaged signal clears 5σ of the star-field noise, the threshold
     * of the calibration above: Pd = Φ(SNR − 5), Pd 50 % for a full plume at 76,500 km. Nothing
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
    /** Bearing error at SNR 1, σ = 1°/SNR (the 1° cell, centroided: 0.2° at the threshold), never better than `bearingFloor_deg`. */
    bearingSigma_deg: 1,
    bearingFloor_deg: 0.05,
    /**
     * The detector's resolution cell (the 1° cell of §5.1): heat sources closer in bearing than this
     * are one spot on the array. Their intensity adds, the plot sits at the intensity-weighted centre
     * and carries the brightest source's identity, as merged radar echoes do (§5.3).
     */
    resolution_deg: 1,
    /** A reactor flash saturates the IRST: its bearing is good to the detector's resolution. */
    flashSigma_deg: 0.2,
    update_s: 1,
    /** IR integrates even longer than ESM: received intensity, IR evidence windows and PSV bearing corrections settle over minutes. */
    smoothing_s: 300,
    /**
     * Radiator heat (contact-picture study §5.2.1): every MW the ship's equipment draws ends up in
     * its radiators, as bright as this fraction of the fixed reference plume. The hotel load (life
     * support, computers, the reactor's idle) is `hotelShare` of the power plant's rating.
     */
    radiator_perMW: 2e-4,
    hotelShare: 0.3,
    /**
     * The calibrated spectral class (a nuclear/fusion drive, a chemical motor, a flare, a cool
     * radiator) is read right with probability 1 − exp(−SNR/spectralSnr). 63 keeps the ranges it
     * was read at before 06.12, when it was 4 on a 1 s look's SNR (the averaged SNR is 5·√10 that).
     */
    spectralSnr: 63,
  },
  jamming: {
    /**
     * Jamming is physical (radarEquation.jamToNoise, §6): a jammer's noise density P·G/B collected
     * over the victim's aperture. A ship screening itself is seen only inside the burn-through range
     * R_bt ≈ R_det² / R_j, R_j where its J/N is 1: the corvette jammer (2 kW, 20 dBi over 100 MHz)
     * against the corvette set gives R_j ≈ 340,000 km, so Burevestnik (11,900 km unjammed on a 60 s
     * frame) burns through at about 420 km, 3.5 % of the detection range (owner, 5 December: a
     * little shorter than the first model's 5 %).
     */
    /** Outside the victim's main lobe the jamming is this much weaker (its receiving sidelobes). */
    sidelobe: 0.01,
    /** Range cells along one beam: noise plots of a jamming strobe fall in these. */
    cellsPerBeam: 11,
  },
  drfm: {
    /** How a DRFM's false targets spread in range, radial speed and bearing. (How many, and for
     * how long, is the EW suite's: ewBlueprints.ts.) */
    rangeSpread_km: 800,
    radialSpread_kms: 0.6,
    bearingSpread_deg: 3,
  },
  /** A chaff reflector's radar return and drift; the kits carried are the EW suite's. */
  /**
   * A chaff load's radar cross-section, m², drawn evenly between these for each kit (how well its
   * dipoles bloom). A seeker weighs it against the ship's aspect cross-section: Kestrel's coated
   * hull is 256 m² beam-on and 85 m² tail-on, so a ship tail-on to the round hides behind most
   * kits, one beam-on outshines most of them.
   * Tuning (docs/_doppler_shift/design/countermeasures.md §3): rcsMax is the main strength lever,
   * 100–200 m² (tail-on, each +25 m² seduces about 15–20 % more rounds; under 85 m² a kit never
   * beats a tail-on Kestrel, over 256 m² it beats a beam-on one). rcsMin sets the luck, 0–50 m²
   * (higher: more predictable).
   */
  chaff: { rcsMin: 12.5, rcsMax: 150, life_s: 3_600 },
  /**
   * Lifetimes (02.12), sized to a fight: a FAST flies 570 s from 3,000 km and about 1,200 s from
   * a captain's 7,000 km standoff, an ARM 1,150–1,500 s, of which its infrared homing is the last
   * 600–1,000 s; a captain fires two rounds, then waits 600 s. A flare (900 s) covers an ARM's
   * infrared phase or a salvo pair; chaff (3,600 s, a game hour, 4× the flare) clutters the whole
   * fight and lingers, fading, into the next round's (missions reopen 1,800 s after a task closes). Both fade linearly from
   * release (a flare's heat, chaff's RCS and its cloud's fuse density) and vanish at life_s.
   */
  flare: { ir: 0.6, life_s: 900 },
  /**
   * A decoy kit is one mixed load, chaff and a flare, ejected together at this speed relative to
   * the ship in a random direction, km/s: about 6 km a minute, so a kit dropped two minutes before
   * impact and a ship that burns away leave the round's burst on the kit outside the fragment field.
   * Tuning, 0.05–0.2: faster separates kit and ship sooner (a late drop pays, the window narrows);
   * slower keeps a burst on the kit near the ship.
   */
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
   * TODO(tune): at 0.05 km/s (now 0.03) the radius was only 6–12 km 2–4 minutes after the drop; an A/B
   * against point chaff (02.12, 12 shots per row) moved the outcome within the noise. To make it
   * matter try bloom_kms 0.1–0.2, then re-tune chaff.rcsMax down (the edge-distance miss makes a
   * kit stronger) and fuseDensity (10–40) for how often a round flies through. countermeasures.md.
   */
  chaffCloud: { on: true, bloom_kms: 0.03, maxRadius_km: 20, fuseDensity: 22 },
  /**
   * A navigation beacon's transmitter: peak power, kW, and its fan beam's gain in the plane, dBi.
   * At its 10⁻³ duty it averages 10 kW; ESM hears it to about 8,400 km.
   */
  beacon: { peakPower_kW: 10_000, gain_dBi: 13 },
  /** A jammer buoy's noise transmitter, omnidirectional (radarEquation.NoiseJammer). */
  buoyJammer: { power_kW: 120, gain_dBi: 0, bandwidth_MHz: 100 },
  /** What navigation beacons and jammer buoys transmit (§5.2.1): the charted pattern of each. */
  beaconEmission: { band_GHz: 9.0, prf_kHz: 0.2, pulse_us: 5, draw_MW: 0 },
  buoyEmission: { band_GHz: 9.5, prf_kHz: 0, pulse_us: 0, draw_MW: 0 },
  /**
   * Radar cross-section (§2). A hull in profile returns its silhouette, length × diameter ×
   * `shapeFactor`, m², times its skin's reflectivity: warships wear radar-absorbent `coating`,
   * merchants and auxiliaries built to commercial standards are bare (`bare`). By aspect: nose 1×,
   * beam 3×.
   */
  rcs: { nose: 1, beam: 3, shapeFactor: 1, coating: 0.5, bare: 1 },
  /** Stern cone closed to ESM and infrared by our own plume while the drive burns (§4). */
  baffle_deg: 30,
  tracker: {
    /**
     * The shown symbol glides to each radar correction with this time constant, s: a quarter of a
     * 60 s frame, so it moves smoothly instead of jumping at every frame.
     */
    radarSmoothing_s: 15,
    /** A source still counts as feeding a track this long after its last plot: two radar frames, the
     * ESM and IR integration times. Older sources drop out of the track's source letters. */
    sourceRecent_s: { [eTrackSource.Radar]: 120, [eTrackSource.Passive]: 120, [eTrackSource.Esm]: 180, [eTrackSource.Infrared]: 300 },
    /** A bearing-only track is CONFIRMED by this many bearings within `confirmFrames` IR updates (§7.1). */
    confirmPlots: 3,
    confirmFrames: 5,
    /**
     * Ranged track score (§7.1), a log-likelihood ratio (Blackman and Popoli §6.2). A new track
     * starts at ln(newTargets_km2 / λ) plus the signal term of its echo; a plot in its gates adds
     * ln(Pd / (λ · 2π√|S|)) − d²/2 plus the signal term; a look expected to see it (Pd ≥ `missPdMin`)
     * that does not adds ln(1 − Pd). λ is the false-plot density the radar throws there (thermal
     * noise by range, debris-field clutter, interference and jamming strobes), and newTargets_km2 the
     * density of new real contacts per reference scan. Wald's test: confirmed at
     * ln((1 − missRisk) / falseRisk), dropped below ln(missRisk / (1 − falseRisk)). `max` caps the
     * score, so that misses can still tell: a held track run below the drop threshold is a memory.
     */
    score: { newTargets_km2: 1e-9, falseRisk: 1e-6, missRisk: 0.1, max: 30 },
    missPdMin: 0.5,
    /**
     * Manoeuvre detection: the normalised position innovation, smoothed with `weight` per plot,
     * flags a manoeuvre above `on` and clears it below `off` (its mean is 2 while the target does
     * what the filter predicts). While flagged, the process noise is `processScale` times larger.
     */
    manoeuvre: { weight: 0.3, on: 6, off: 3, processScale: 25 },
    /** SNR smoothing per plot for the expected detection probability. */
    snrSmoothing: 0.3,
    /** Gates: position, chi-squared with 2 degrees of freedom (99.9 %); Doppler, in sigma. */
    gatePosition: 13.8,
    gateRadial: 3,
    /**
     * ACQ → TRK (§7.1): this many ranged updates in the gates in a row (ARPA's 20–30 scans),
     * spanning at least `trackMin_s`. This many missed looks in a row restart the count.
     */
    trackUpdates: 20,
    trackMin_s: 180,
    steadyMissReset: 2,

    /** Course is known when the velocity's sigma is under a third of the speed, or under this, km/s. */
    courseKnownFloor_kms: 0.05,
    /** COASTING after three frames without a plot. */
    coast_s: 180,
    /**
     * A coasting track keeps its prediction while its uncertainty grows: the last measured error,
     * plus the velocity error times the age, plus a·t²/2 for a manoeuvre it could have made. a is a
     * third of the Kestrel dry full-thrust acceleration (one sigma of the possible). LOST when
     * the ship forgets it `lost_s` after its last contact (§7.1).
     */
    manoeuvreSigma_kms2: 0.0023,
    /**
     * The most a ship out of our sight can change its velocity unnoticed, km/s: the fastest an AI
     * captain cruises (ai/cruise.ts, evade); a longer burn is a plume our infrared would see.
     * It bounds a dead-reckoned contact's error to grow linearly, not as t².
     */
    unseenSpeedChange_kms: 1,
    /** Before a second ranged plot the cross-range velocity is unknown: its one-sigma, km/s. */
    initialVelocitySigma_kms: 2,
    /**
     * Refinement (§7.2.1): a new contact's first estimate carries a systematic offset (glint,
     * calibration, multipath), in position only: `bias_rel` of its range, at least `bias_km`. Each
     * ranged plot shrinks the offset toward the sensor's accuracy (never below it) by
     * exp(−w·refinement·√(Δt/biasLook_s)), with the plot's refinement quality, Δt the time since
     * the last plot (capped at `biasGapCap_s`) and w = SNR / (SNR + biasSnrHalf). Looks close
     * together are correlated and add less.
     */
    bias_rel: 0.06,
    bias_km: 20,
    biasLook_s: 60,
    biasGapCap_s: 600,
    biasSnrHalf: 10,
    lost_s: 3_600,
    /** A bearing-only track (ESM, IR) is lost after this long without a bearing. */
    bearingLost_s: 600,
    /**
     * Bearing-only filter (§5.3), two models. STEADY: the bearing's random-walk density, rad²/s.
     * TURNING: a new track's bearing-rate one-sigma, rad/s (0.3°/s, a 5 km/s crossing at 1,000 km),
     * and the density of its white bearing acceleration, rad²/s³, which lets it follow the line of
     * sight turning under the observer's or the target's burn. A new track starts TURNING with
     * `bearingTurningPrior`; the models trade weight with time constant `bearingModeSwitch_s`.
     * An unheard bearing whose predicted error has grown past `bearingMemoryWiden` times its last
     * estimate's is a memory in association.
     */
    bearingWalkDensity: 1e-9,
    bearingRateSigma0_rads: 0.005,
    bearingAccelDensity: 3e-9,
    bearingTurningPrior: 0.5,
    bearingModeSwitch_s: 300,
    bearingMemoryWiden: 2,
    /**
     * Bearing-only smoothing (§5.3, `eBearingFilter`). ALPHA_BETA_GAMMA, the default: bearing, rate
     * and acceleration, each derivative estimated once the looks resolve it against the steepest
     * pass (`kalman`), then an exponential moving average whose memory follows the intercept's
     * error, τ = `alphaBetaGamma.memory`·(σ/jerk)^⅓ game seconds (1: the optimal filter's
     * bandwidth; larger is steadier and lags a turning bearing more). Its gate is the prediction's
     * error over the intercept's, `centroid.gate`. Observed turn rate/acceleration and sustained
     * excess innovation shorten the memory on a close pass; missed looks grow its gate.
     * KALMAN, an option, uses `kalman`. The kept IMM
     * uses `bearingWalkDensity`, `bearingRateSigma0_rads`, `bearingAccelDensity`,
     * `bearingTurningPrior` and `bearingModeSwitch_s`.
     */
    bearingFilter: eBearingFilter.AlphaBetaGamma as eBearingFilter,
    /** Huber-bounded corrections keep a single noisy intercept from jerking the bearing. */
    alphaBetaGamma: { memory: 1, correctionSigma: 1.5 },
    /**
     * KALMAN: the steepest line-of-sight motion it follows, a straight pass at `passSpeed_kms`
     * with closest range `passRange_km`: bearing rate up to v/d, acceleration up to (3√3/8)(v/d)²,
     * jerk up to 2(v/d)³. The rate and acceleration are a new track's prior, the jerk the process
     * noise. Its gate is the predicted bearing's error over the intercept's, the bearing part held
     * to `gateSigma_deg`.
     */
    kalman: { passSpeed_kms: 3, passRange_km: 1000, gateSigma_deg: 1 },
    /**
     * Bearing-only tracking (sensor-model §5.3). CENTROID, the default: per look each track takes
     * the SNR-weighted centroid of every intercept in its gate (`gate`, d², χ² 99.9 % at one
     * degree of freedom); when `share` of one track's intercepts on a look also fed another, their
     * gates overlap and they are one group; a track's glow, like a phosphor's, rises by `attack` of what is left at each look
     * that detects it and fades with `decay_s` of its slowest sensor: CONFIRMED above `confirm`
     * (three looks in a row), LOST (a tentative one dropped) below `lost`. A tentative track also
     * expires when no observation remains in its confirmation window. A source that falls
     * silent is forgotten in about decay_s·ln(1/lost): 46 s of ESM or IRST, both looking every second. The kept
     * NEAREST_NEIGHBOUR method uses `confirmPlots`, `confirmFrames`, `score` and `bearingLost_s`.
     */
    bearingTracking: eBearingTracking.Centroid as eBearingTracking,
    centroid: {
      gate: 10.8,
      share: 1,
      attack: 0.4,
      confirm: 0.75,
      lost: 0.1,
      decay_s: { [eBearingSensor.Esm]: 20, [eBearingSensor.Ir]: 20 } as Record<eBearingSensor, number>,
    },
    /** A TENTATIVE track that gets no second plot is dropped after this long: three frames. */
    tentative_s: 180,
    /** A LOST track stays in contact memory this long; neither its symbol nor its bearing is drawn. */
    lostShown_s: 900,
    /**
     * Contacts no sensor holds (DR, DATUM, LOST) the CMS keeps at most: past that the oldest are
     * forgotten, LOST first. Above the sector's ship limit (22) plus a few wrecks' fragments.
     */
    memoryLimit: 32,
    /** Nominal unobserved speed scale, km/s; measured motion and its uncertainty expand it, with no global speed cap. */
    unobservedSpeedSigma_kms: 5,
  },
} as const;
