// Physical signatures, observation provenance and the observer contact picture.
// Keep serialized values stable across saved scenarios and replay fixtures.

/**
 * How a search radar's plot extractor treats the range–Doppler coupling of its chirped pulse
 * (radars.json `rangeDoppler`, Waveform.RangeDopplerCoupling_s). Values are stable serialized identifiers.
 */
export enum eRangeDoppler {
  /** The extractor removes the shift with the RV it measured: only the coupling times the RV's error remains, and the plot reports it. */
  Corrected = 'corrected',
  /**
   * The plot keeps the shift left by the filter it was matched in, the coupling times the true RV
   * less that filter's: a bias that follows the target's motion, not in its reported error.
   */
  Uncorrected = 'uncorrected',
  /** An unmodulated pulse: no chirp, so no coupling (its resolution is its own length, cτ/2). */
  None = 'none',
}

/**
 * How a search radar processes its echoes (radars.json `processing`, Waveform's Doppler responses).
 * Values are stable serialized identifiers.
 */
export enum eRadarProcessing {
  /**
   * Coherent: a bank of Doppler filters, each matched to its own radial speed, spaced half the
   * pulse's bandwidth across ±`dopplerCoverage_kms`. It measures RV and runs MTI; an echo between
   * two filters loses a little (straddle), one beyond the bank fades out within one bandwidth.
   */
  Doppler = 'doppler',
  /**
   * Incoherent: one wide receiver filter that passes ±`dopplerCoverage_kms` of Doppler at the
   * price of its extra noise. It measures no RV and has no MTI; Doppler separates nothing.
   */
  Incoherent = 'incoherent',
}

/** How the game presents a second possible position on a search display. */
export enum eSearchPattern
{
    /** One repeating range scale. */
    Single = 'single',
    /** Inconsistent positions leave alternating paint on the scope. */
    Staggered = 'staggered',
    /** Repeated observations resolve a faint position. */
    Majority = 'majority',
}

/** NSR processing for one contact. The three stages follow TEN, ACQ and TRK respectively. */
export enum eSearchStage
{
    Search = 'SRC',
    RangeWhileSearch = 'RWS',
    TrackWhileScan = 'TWS',
}

/** Fire-control operating state, independent of the search radar. */
export enum eFireControlMode {
  Off = 'OFF',
  Standby = 'STBY',
  Track = 'TRACK',
  Illuminate = 'ILLUM',
}

/** Physical object kind in simulation truth, never a sensor conclusion. Values are stable serialized identifiers. */
export enum eObjectKind {
  /** A spacecraft represented by the ship simulation. */
  Ship = 'ship',
  /** A natural solid body. */
  Asteroid = 'asteroid',
  /** A short-lived cloud of particles from an active asteroid. */
  Ejecta = 'ejecta',
  /** A navigation transmitter. Chart publication is a separate scenario decision. */
  Beacon = 'beacon',
  /** An independent electronic-warfare transmitter. */
  JammerBuoy = 'jammerBuoy',
  /** A radar-reflecting dipole cloud. */
  Chaff = 'chaff',
  /** A hot infrared decoy. */
  Flare = 'flare',
  /** A guided weapon in flight. */
  Torpedo = 'torpedo',
  /** A fragment left by a destroyed spacecraft. */
  Debris = 'debris',
}

/** Public role announced by radio, without revealing affiliation. Stable values are the display codes. */
export enum eBroadcastRole {
  /** A charted navigation or electronic-warfare transmitter. */
  Nav = 'NAV',
  /** A ship transmission; its hull and navy still require identification evidence. */
  Ship = 'SHIP',
}

/**
 * The calibrated spectrum of the brightest heat source: a nuclear/fusion drive, a chemical
 * motor, a flare's black body, or a ship's cool radiators. Values are stable serialized identifiers.
 */
export enum eSpectralClass {
  /** Nuclear-plume proxy, including hot hydrogen and hot water; not a physical spectral-line model. */
  Ntr = 'ntr',
  /** Hot fusion-drive exhaust; a broad game spectral family, not a fuel assay. */
  Fusion = 'fusion',
  /** Chemical rocket exhaust, including a burning torpedo motor. */
  Chemical = 'chemical',
  /** Thermal countermeasure radiation. */
  Flare = 'flare',
  /** Waste heat from a ship's radiators. */
  Radiator = 'radiator',
  /** A cold grey body: an asteroid or another natural body warmed by its star. */
  Body = 'body',
}

/** Spectral groups used in track association and classification. Values are stable serialized identifiers. */
export enum eSpectralGroup {
  /** A nuclear drive or ship radiator; both support the vessel hypothesis. */
  Ship = 'ship',
  /** A chemical motor, as used by torpedoes. */
  Motor = 'motor',
  /** A hot decoy flare. */
  Flare = 'flare',
  /** A natural body: no vessel. */
  Body = 'body',
}

/** Radio emitters ESM distinguishes by their pattern. Stable serialized values also label its evidence. */
export enum eEmitterKind {
  /** Active search radar illumination. */
  Radar = 'radar',
  /** Directed fire-control illumination; hearing it implies a LOCK on this receiver. */
  FireControl = 'fc',
  /** Electronic-warfare noise or deception transmission. */
  Jammer = 'jammer',
  /** Identification interrogation burst in the emitting navy's mode. */
  Iff = 'iff',
  /** Identification reply burst on the shared transponder mode. */
  Transponder = 'xpdr',
  /** Active torpedo seeker transmission. */
  Seeker = 'seeker',
  /** Weak unintended RF leakage from powered equipment, resolved as measured frequency lines. */
  Equipment = 'equipment',
  /** A comms terminal's message burst on its net's channel. */
  Datalink = 'link',
}

/** Stable table indices. Line starts the presence and level blocks, each indexed by the equipment channel plan. */
export enum eIdentityFeature
{
    Size = 0,
    Heat = 1,
    Acceleration = 3,
    Search = 4,
    Tracking = 5,
    Jammer = 6,
    Interrogator = 7,
    Transponder = 8,
    Link = 9,
    Radio = 10,
    Profile = 11,
    Plume = 12,
    Line = 13,
}

/** Origin of a ranged observation. Values are stable serialized sensor identifiers. */
export enum eRangeSensor {
  /** Echo measured by our own active radar. */
  Radar = 'radar',
  /** Bistatic echo measured from another transmitter's illumination. */
  Passive = 'passive',
}

/** Origin of a bearing observation. Values are stable serialized sensor identifiers. */
export enum eBearingSensor {
  /** Electronic support receiver: radio emissions and their carrier Doppler. */
  Esm = 'esm',
  /** Infrared search and track: heat sources and their spectra. */
  Ir = 'ir',
}

/** Observation sources contributing to a track. Stable values are the bridge source-lamp codes. */
export enum eTrackSource {
  /** Own active radar supplied a ranged plot. */
  Radar = 'R',
  /** Passive radar supplied a bistatic ranged plot. */
  Passive = 'P',
  /** ESM supplied a radio-emitter bearing. */
  Esm = 'E',
  /** IRST supplied a heat-source bearing. */
  Infrared = 'I',
}

/** Independent observation histories. Search and fire control share the bridge's R lamp. */
export enum eObservationChannel
{
    Search = 'search',
    FireControl = 'fireControl',
    Passive = 'passive',
    Esm = 'esm',
    Infrared = 'infrared',
}

/** Installed sensor roles used by sensors.json and the damage system. Values are stable serialized keys. */
export enum eSensorUnitKey {
  /** Combat management system: track processing and contact identification. */
  Cms = 'cms',
  /** Electronic support receiver: passive radio observations. */
  Esm = 'esm',
  /** Infrared search and track: passive heat observations. */
  Irst = 'irst',
  /** Passive coherent location: ranged echoes of other transmitters. */
  Pcl = 'pcl',
}

/** Per-channel existence law. Values double as the stable scenario identifiers. */
export enum eExistenceModel {
  /** A: Wald's sequential test, one roll per look at the channel's revisit. */
  Sequential = 'A',
  /** B: consecutive radar visits, sequential evidence on other channels. */
  RadarVisits = 'B',
  /** C: a chain of hits and a run of misses using the events sampled by the receiver. */
  Hazard = 'C',
  /** D: conditional evidence against one threshold drawn per sighting. */
  Evidence = 'D',
}

/** Tracker lifecycle, distinct from the bridge's eTrackMode. Values are stable serialized identifiers. */
export enum eTrackStatus {
  /** Observations exist, but the confirmation test has not passed. */
  Tentative = 'tentative',
  /** The contact is established and still has a recent observation. */
  Confirmed = 'confirmed',
  /** The contact is remembered without a recent observation. */
  Coasting = 'coasting',
  /** The retention deadline passed; its last position is displayed temporarily. */
  Lost = 'lost',
}

/**
 * What holds a contact now, shown on the contact list and the card. Serialized values are
 * the stable display codes.
 */
export enum eTrackMode {
  /** Tentative: a raw echo (an anonymous dot) or a raw bearing, its score below confirmation. */
  Tentative = 'TEN',
  /** Acquiring: a confirmed ranged track still proving a steady echo; a place, no course. */
  Acquiring = 'ACQ',
  /** Tracking: a steady ranged echo; course, speed and CPA once the velocity is known. */
  Tracking = 'TRK',
  /** Bearing only: a confirmed ESM or IR track with no range. */
  Bearing = 'BRG',
  /** Passive: a former TRK held now by bearings alone, its range dead-reckoned. */
  Passive = 'PSV',
  /** Dead reckoning: no sensor holds it; a virtual target carried along its last velocity. */
  DeadReckoning = 'DR',
  /** Datum: the place of last contact and how far it could be from it; even the direction is lost. */
  Datum = 'DATUM',
  /** Lost: forgotten, shown greyed at its last place for a while. */
  Lost = 'LOST',
}

/** Our relationship to the estimated side, independent of actions. */
export enum eAffiliation {
  Friend = 'FRIEND',
  Neutral = 'NEUTRAL',
  Enemy = 'ENEMY',
}

/** A change in the contact picture the CMS calls out to the bridge. Stable serialized values. */
export enum eContactCall {
  /** A track was confirmed for the first time. */
  New = 'new',
  /** A previously lost contact returns within the same lifetime. */
  Recovered = 'recovered',
  /** Its class became firm. */
  Classified = 'classified',
  /** Its standard identity became hostile, friend or neutral. */
  Identified = 'identified',
  /** The track passed its retention deadline. */
  Lost = 'lost',
}

/** Observed battle damage assessment. Stable serialized values are the bridge display codes. */
export enum eAssessment {
  /** An impact was observed, without confirmation of destruction. */
  Hit = 'HIT',
  /** The struck contact has remained silent and shown no further drive plume. */
  Mia = 'MIA',
  /** A witnessed destruction flash was uniquely attributed to this contact. */
  Kia = 'KIA',
}

/** Broad classifications from contact evidence or an explicit public chart entry. Values are display codes. */
export enum eCategory {
  /** A spacecraft, before its rank, class and hull are identified. */
  Vessel = 'VESSEL',
  /** A weapon in flight, with a torpedo type as its next classification rung. */
  Ordnance = 'ORDNANCE',
  /** A radar or infrared countermeasure. */
  Decoy = 'DECOY',
  /** A natural solid body. */
  Rock = 'ROCK',
  /** A fragment consistent with a destroyed spacecraft. */
  Debris = 'DEBRIS',
  /** A navigation aid explicitly listed on the public chart. */
  Beacon = 'NAV BEACON',
  /** A charted electronic-warfare buoy. This label alone implies no affiliation. */
  JammerBuoy = 'EW BUOY',
}
