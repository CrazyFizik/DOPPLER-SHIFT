// Sensor tuning: the starting values of docs/sensors/sensor-model.md §9 and §11, in one plain
// object. Every time is in game seconds: the default warp is ×60, so one real second is a game
// minute, and every time below is chosen so the plot changes smoothly at ×60, not only at ×1.

export const SENSOR_TUNING = {
  radar: {
    /** A corvette in profile at full power is detected with Pd = 0.5 at this range (§3.2). */
    rangeRef_km: 30_000,
    /**
     * Frame time of the electronically scanned array: every direction gets one dwell per frame;
     * there is no rotating antenna, only the time to search the whole sky. The search radar
     * equation ties it to range: SNR ∝ P·T_frame·σ / (Ω·R⁴), so R_ref holds for this frame and a
     * frame k times longer sees k^(1/4) farther (§11).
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
    /**
     * Identification without an IFF reply (sensor-model 7.6), piece by piece.
     * Radar (NCTR): every range plot of a track is a look at its echo, worth min(1, SNR/lookSnr):
     * a full look needs an echo strong enough to resolve the hull's features, 20 dB; a faint
     * echo far out gives a fraction. After `rankLooks` the echo's size gives the rank (I-IV),
     * after `classLooks` the class and so the navy, after `nameLooks` the hull itself, its name.
     * The search radar gives a look per frame (30-60 s); a fire-control LOCK one per lock
     * interval (5-10 s): lighting a contact on purpose identifies it several times sooner.
     * ESM: after `esmId_s` of hearing its search radar the set's pulse pattern gives the likely
     * class and navy, never the rank or the name: slow and incomplete. A launch gives the navy at once.
     */
    identify: { lookSnr: 100, rankLooks: 4, classLooks: 12, nameLooks: 30, esmId_s: 900 },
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
    /** Bistatic loss of a passive receiver against the illuminator's own receiver: SNR × this. */
    bistaticLoss: 0.01,
    /** Range-sum error of a bistatic plot, km, at SNR 1. */
    rangeResolution_km: 300,
    /** No passive plot is better than this along the line of sight, km, however strong the echo. */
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
    /** A radar at full power is heard out to this range: three times the radar's own (§3.6). */
    rangeRef_km: 90_000,
    /** Bearing error at SNR 1, σ = 2°/√SNR (§4), never better than `bearingFloor_deg`. */
    bearingSigma_deg: 2,
    bearingFloor_deg: 0.2,
    /**
     * The carrier Doppler gives the emitter's radial speed only roughly: its exact frequency is not
     * known, only its type's nominal one. One-sigma error, km/s.
     */
    radialSigma_kms: 0.5,
    update_s: 1,
    /** ESM integrates its bearings over this time constant: late, but steady (§11). */
    smoothing_s: 180,
  },
  ir: {
    /** Wide-field IR, deliberately half-blind: a full plume gives SNR 1 at this range. */
    rangeRef_km: 120_000,
    bearingSigma_deg: 1,
    update_s: 10,
    /** IR integrates even longer than ESM: a plume bearing settles over minutes. */
    smoothing_s: 300,
  },
  jamming: {
    /**
     * A full-power jammer's jam-to-noise ratio is 1 at this range, in the main lobe (§6). A ship
     * screening itself is then seen only inside the burn-through range, where
     * SNR_ref·R_ref⁴ / (R_j²·R²) reaches the threshold: about 1,700 km for a corvette.
     */
    rangeRef_km: 600_000,
    /** Outside the main lobe the jamming is this much weaker. */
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
   * A chaff load's radar cross-section, drawn evenly between these for each kit (how well its
   * dipoles bloom), relative to Kestrel's beam-on profile. A seeker weighs it against the ship's
   * aspect cross-section (nose 1/3, beam 1): a ship tail-on to the round hides behind most kits,
   * one beam-on outshines most of them.
   * Tuning (docs/_doppler_shift/design/countermeasures.md §3): rcsMax is the main strength lever,
   * 0.4–0.8 (tail-on, each +0.1 seduces about 15–20 % more rounds; under 0.33 a kit never beats a
   * tail-on Kestrel, over 1.0 it beats a beam-on one). rcsMin sets the luck, 0–0.2 (higher: more
   * predictable).
   */
  chaff: { rcsMin: 0.05, rcsMax: 0.6, life_s: 3_600 },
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
  /** A navigation beacon's transmitter power, relative to a warship radar. */
  beaconPower: 0.02,
  /** Radar cross-section by aspect: nose 1×, beam 3× (§2). */
  rcs: { nose: 1, beam: 3 },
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
    sourceRecent_s: { R: 120, P: 120, E: 180, I: 300 },
    /** CONFIRMED: this many plots within the last `confirmFrames` frames (§7.1). */
    confirmPlots: 3,
    confirmFrames: 5,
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
     * calibration, multipath): `bias_rel` of its range, at least `bias_km`, and `biasVelocity_kms`
     * in velocity. Each ranged plot shrinks the position offset toward the sensor's accuracy (never
     * below it) by exp(−w·refinement·√(Δt/biasLook_s)), with the plot's refinement quality, Δt the
     * time since the last plot (capped at `biasGapCap_s`) and w = SNR / (SNR + biasSnrHalf). Looks
     * close together are correlated and add less.
     */
    bias_rel: 0.06,
    bias_km: 20,
    biasVelocity_kms: 0.6,
    biasLook_s: 60,
    biasGapCap_s: 600,
    biasSnrHalf: 10,
    lost_s: 3_600,
    /** A bearing-only track (ESM, IR) is lost after this long without a bearing. */
    bearingLost_s: 600,
    /** A TENTATIVE track that gets no second plot is dropped after this long: three frames. */
    tentative_s: 180,
    /** A LOST track stays at its last position, greyed, this long (IEC 62288: a lost target keeps its place). */
    lostShown_s: 900,
    /** A track shows its velocity vector after this many range plots (ARPA: a vector after about a minute). */
    matureUpdates: 3,
    /** A plot with no hidden object joins a false track within this many sigma... */
    gateSigma: 3,
    /** ...and only if the track would not need to move faster than this, km/s. */
    maxSpeed_kms: 5,
    /**
     * Clutter map: inside a charted debris field a track needs all of `confirmFrames` frames,
     * not `confirmPlots` of them, before it is confirmed (a clutter-map threshold).
     */
    clutterConfirmPlots: 5,
  },
} as const;
